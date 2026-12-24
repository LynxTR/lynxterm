//! Databases: saved connections, and open ones behind database tabs. One result shape for every
//! engine, values as text: INT8 and NUMERIC stay exact in the webview.

use std::collections::HashMap;
use std::pin::pin;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use data_encoding::HEXLOWER;
use futures_util::TryStreamExt;
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper_util::rt::TokioIo;
use mysql_async::prelude::Queryable;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::State;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;
use tokio_postgres::{NoTls, SimpleQueryMessage, config::SslMode};
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::client::danger::{
    HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
};
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use tokio_rustls::rustls::{self, ClientConfig, DigitallySignedStruct, SignatureScheme};

use crate::err;
use crate::logs::quote;
use crate::ssh;
use crate::vault::{Vault, ensure_id};

pub const KIND: &str = "database";
const MAX_ROWS: usize = 1000;
const MAX_BYTES: usize = 16 << 20;
const OPEN_WAIT: Duration = Duration::from_secs(20);
/// Frontend reads this prefix to offer Reconnect.
const LOST: &str = "Connection lost.";

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct Database {
    id: String,
    name: String,
    /// postgres, cockroach, mysql, mariadb, sqlite, clickhouse
    engine: String,
    /// Empty: straight from this machine.
    host_id: String,
    address: String,
    port: u16,
    /// SQLite: path of the file.
    database: String,
    user: String,
    /// Never in databases_list. Empty on save keeps stored one.
    #[serde(skip_serializing_if = "String::is_empty")]
    password: String,
    /// databases_list only, instead of password.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    has_password: bool,
    /// Missing must mean read-only, so not the other way round.
    writes: bool,
    tls: bool,
    /// SHA-256 of a certificate the user trusted by hand.
    cert: String,
    /// `schema.table`
    pinned: Vec<String>,
    /// Fields from newer app versions. Kept: older app's save can't drop them.
    #[serde(flatten)]
    extra: serde_json::Map<String, Value>,
}

#[tauri::command]
pub fn databases_list(vault: State<'_, Vault>) -> Result<Vec<Database>, String> {
    let items = vault.with(|v| v.list::<Database>(KIND))?;
    Ok(items
        .into_iter()
        .map(|(id, d)| Database {
            id,
            has_password: !d.password.is_empty(),
            password: String::new(),
            ..d
        })
        .collect())
}

/// Frontend never has the saved password: blank means that one.
fn fill_password(vault: &Vault, database: &mut Database) {
    if !database.id.is_empty() && database.password.is_empty() {
        let old = vault.with(|v| v.get_kind::<Database>(&database.id, KIND));
        database.password = old.map(|old| old.password).unwrap_or_default();
    }
    database.has_password = false;
}

#[tauri::command]
pub fn database_save(vault: State<'_, Vault>, mut database: Database) -> Result<String, String> {
    fill_password(&vault, &mut database);
    ensure_id(&mut database.id)?;
    vault.with(|v| v.put(&database.id, KIND, &database))?;
    Ok(database.id)
}

type Row = Vec<Option<String>>;

#[derive(Serialize, Default)]
pub struct Rows {
    columns: Vec<String>,
    rows: Vec<Row>,
    affected: Option<u64>,
    capped: bool,
    ms: u64,
    #[serde(skip)]
    max: usize,
    #[serde(skip)]
    bytes: usize,
}

impl Rows {
    fn new(max: usize) -> Self {
        Self {
            max,
            ..Default::default()
        }
    }

    /// Several statements: last one that returns rows wins.
    fn start(&mut self, columns: Vec<String>) {
        *self = Self {
            columns,
            ..Self::new(self.max)
        };
    }

    /// False once full.
    fn push(&mut self, row: Row) -> bool {
        if self.rows.len() >= self.max || self.bytes > MAX_BYTES {
            self.capped = true;
            return false;
        }
        self.bytes += row.iter().flatten().map(String::len).sum::<usize>();
        self.rows.push(row);
        true
    }
}

enum Conn {
    /// Lock: two callers at once would end each other's transaction.
    Postgres(tokio::sync::Mutex<tokio_postgres::Client>),
    MySql(tokio::sync::Mutex<mysql_async::Conn>),
    /// New connection per query. True: server is read-only for this user, refuses settings.
    ClickHouse(bool),
    Sqlite,
}

struct Db {
    saved: Database,
    /// Own SSH connection: tunnel ends with it.
    ssh: Option<ssh::Handle>,
    conn: Conn,
}

#[derive(Default)]
pub struct Databases {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Arc<Db>>>,
}

impl Databases {
    fn get(&self, id: u32) -> Result<Arc<Db>, String> {
        let open = self.open.lock().unwrap();
        open.get(&id).cloned().ok_or_else(|| LOST.into())
    }

    pub fn clear(&self) {
        self.open.lock().unwrap().clear();
    }
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}
type Io = Box<dyn Stream>;

async fn dial(ssh: Option<&ssh::Handle>, db: &Database) -> Result<Io, String> {
    Ok(match ssh {
        Some(ssh) => Box::new(
            ssh.channel_open_direct_tcpip(&db.address, db.port.into(), "127.0.0.1", 0)
                .await
                .map_err(|e| {
                    let e = ssh::describe(e);
                    format!("The host can't reach {}:{}: {e}", db.address, db.port)
                })?
                .into_stream(),
        ),
        None => Box::new(
            TcpStream::connect((db.address.as_str(), db.port))
                .await
                .map_err(|e| format!("Can't reach {}:{}: {e}", db.address, db.port))?,
        ),
    })
}

/// System roots, or the one certificate the user trusted (self-signed, own CA).
#[derive(Debug)]
struct Trust {
    system: rustls_platform_verifier::Verifier,
    cert: String,
}

impl ServerCertVerifier for Trust {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        chain: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let print = HEXLOWER.encode(&Sha256::digest(cert));
        if print == self.cert {
            return Ok(ServerCertVerified::assertion());
        }
        // Frontend reads this prefix to show "trust this certificate?" prompt.
        (self.system.verify_server_cert(cert, chain, name, ocsp, now))
            .map_err(|e| rustls::Error::General(format!("unknown-cert:{print}:{e}")))
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.system.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.system.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.system.supported_verify_schemes()
    }
}

async fn tls(io: Io, db: &Database) -> Result<Io, String> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let trust = Trust {
        system: rustls_platform_verifier::Verifier::new(provider.clone()).map_err(err)?,
        cert: db.cert.clone(),
    };
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(err)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(trust))
        .with_no_client_auth();
    let name = ServerName::try_from(db.address.clone()).map_err(err)?;
    let stream = TlsConnector::from(Arc::new(config)).connect(name, io).await;
    Ok(Box::new(stream.map_err(|e| {
        let e = e.to_string();
        e.find("unknown-cert:").map_or(e.clone(), |i| e[i..].into())
    })?))
}

/// TLS set up here, so the client gets a ready stream and same trust rule as other engines.
async fn postgres_io(ssh: Option<&ssh::Handle>, db: &Database) -> Result<Io, String> {
    let mut io = dial(ssh, db).await?;
    if !db.tls {
        return Ok(io);
    }
    // SSLRequest
    io.write_all(&[0, 0, 0, 8, 4, 210, 22, 47])
        .await
        .map_err(err)?;
    if io.read_u8().await.map_err(err)? != b'S' {
        return Err("The server has TLS off. Turn TLS off here too.".into());
    }
    tls(io, db).await
}

async fn postgres(ssh: Option<&ssh::Handle>, db: &Database) -> Result<Conn, String> {
    let io = postgres_io(ssh, db).await?;
    let mut config = tokio_postgres::Config::new();
    config
        .user(&db.user)
        .password(&db.password)
        .application_name("lynxterm")
        .ssl_mode(SslMode::Disable);
    if !db.database.is_empty() {
        config.dbname(&db.database);
    }
    let (client, connection) = (config.connect_raw(io, NoTls).await)
        .map_err(|e| postgres_error(&e, "").replace(LOST, "Couldn't connect:"))?;
    // Ends when client drops.
    tauri::async_runtime::spawn(connection);
    if !db.writes {
        let sql = "set default_transaction_read_only = on; set statement_timeout = '60s'";
        client
            .batch_execute(sql)
            .await
            .map_err(|e| postgres_error(&e, sql))?;
    }
    Ok(Conn::Postgres(client.into()))
}

fn postgres_error(e: &tokio_postgres::Error, sql: &str) -> String {
    let Some(db) = e.as_db_error() else {
        let cause = std::error::Error::source(e).map(|s| format!(" {s}"));
        return format!("{LOST} {e}{}", cause.unwrap_or_default());
    };
    let mut text = db.message().to_owned();
    if let Some(tokio_postgres::error::ErrorPosition::Original(at)) = db.position() {
        let before = sql.chars().take((*at as usize).saturating_sub(1));
        text += &format!(" (line {})", before.filter(|c| *c == '\n').count() + 1);
    }
    for more in [db.detail(), db.hint()].into_iter().flatten() {
        text += &format!("\n{more}");
    }
    text
}

/// mysql_async takes no ready stream: one connection through 127.0.0.1, then listener is gone.
async fn once_on_loopback(mut io: Io) -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(err)?;
    let port = listener.local_addr().map_err(err)?.port();
    tauri::async_runtime::spawn(async move {
        if let Ok(Ok((mut socket, _))) = timeout(OPEN_WAIT, listener.accept()).await {
            drop(listener);
            let _ = tokio::io::copy_bidirectional(&mut socket, &mut io).await;
        }
    });
    Ok(port)
}

async fn mysql(ssh: Option<&ssh::Handle>, db: &Database) -> Result<Conn, String> {
    let (host, port) = match ssh {
        Some(_) => (
            "127.0.0.1".into(),
            once_on_loopback(dial(ssh, db).await?).await?,
        ),
        None => (db.address.clone(), db.port),
    };
    // Unless a statement has its own LIMIT.
    let mut init = vec![format!("set session sql_select_limit = {}", MAX_ROWS + 1)];
    if !db.writes {
        init.push(match db.engine.as_str() {
            "mariadb" => "set session max_statement_time = 60".into(),
            _ => "set session max_execution_time = 60000".into(),
        });
    }
    let opts = mysql_async::OptsBuilder::default()
        .ip_or_hostname(host)
        .tcp_port(port)
        .prefer_socket(false)
        .user(Some(&db.user))
        .pass(Some(&db.password))
        .db_name((!db.database.is_empty()).then_some(&db.database))
        .init(init)
        // ponytail: public certificates only, client has no hook for trusting one by hand.
        .ssl_opts(db.tls.then(|| {
            mysql_async::SslOpts::default()
                .with_danger_tls_hostname_override(Some(db.address.clone()))
        }));
    let conn = mysql_async::Conn::new(opts).await.map_err(|e| {
        let e = mysql_error(e).replace(LOST, "Couldn't connect:");
        match db.tls && e.contains("certificate") {
            true => format!("{e}\nOver SSH you can turn TLS off: the tunnel encrypts already."),
            false => e,
        }
    })?;
    Ok(Conn::MySql(conn.into()))
}

async fn mysql_rows(conn: &mut mysql_async::Conn, sql: &str, out: &mut Rows) -> Result<(), String> {
    let mut result = conn.query_iter(sql).await.map_err(mysql_error)?;
    loop {
        let columns = result.columns().unwrap_or_default();
        if !columns.is_empty() {
            out.start(columns.iter().map(|c| c.name_str().into_owned()).collect());
        }
        out.affected = Some(result.affected_rows());
        while let Some(row) = result.next().await.map_err(mysql_error)? {
            out.push(row.unwrap().into_iter().map(mysql_text).collect());
        }
        if result.is_empty() {
            // Last statement without rows of its own.
            out.affected = Some(result.affected_rows());
            // is_empty is also true when a later statement failed: its error waits here.
            result.next().await.map_err(mysql_error)?;
            return Ok(());
        }
    }
}

fn mysql_error(e: mysql_async::Error) -> String {
    match e {
        mysql_async::Error::Server(e) => format!("{} ({})", e.message, e.code),
        e => format!("{LOST} {e}"),
    }
}

fn mysql_text(value: mysql_async::Value) -> Option<String> {
    match value {
        mysql_async::Value::NULL => None,
        mysql_async::Value::Bytes(b) => Some(
            String::from_utf8(b).unwrap_or_else(|e| format!("0x{}", HEXLOWER.encode(e.as_bytes()))),
        ),
        v => Some(v.as_sql(true).trim_matches('\'').to_owned()),
    }
}

async fn clickhouse(
    ssh: Option<&ssh::Handle>,
    db: &Database,
    plain: bool,
    sql: &str,
    out: &mut Rows,
) -> Result<(), String> {
    let mut io = dial(ssh, db).await?;
    if db.tls {
        io = tls(io, db).await?;
    }
    clickhouse_on(io, db, plain, sql, out).await
}

async fn clickhouse_on(
    io: Io,
    db: &Database,
    plain: bool,
    sql: &str,
    out: &mut Rows,
) -> Result<(), String> {
    let mut url = reqwest::Url::parse("http://db/").map_err(err)?;
    url.query_pairs_mut()
        .append_pair("default_format", "JSONCompactEachRowWithNames");
    if !db.database.is_empty() {
        url.query_pairs_mut().append_pair("database", &db.database);
    }
    if !plain {
        // Quoted: numbers over 64 bits and decimals would lose digits as JSON numbers.
        url.query_pairs_mut()
            .append_pair("output_format_json_quote_64bit_integers", "1")
            .append_pair("output_format_json_quote_decimals", "1")
            .append_pair("output_format_json_quote_denormals", "1");
        if !db.writes {
            url.query_pairs_mut()
                .append_pair("readonly", "1")
                .append_pair("max_execution_time", "60")
                .append_pair("cancel_http_readonly_queries_on_client_close", "1");
        }
    }
    let request = hyper::Request::post(format!("/?{}", url.query().unwrap_or_default()))
        .header("host", format!("{}:{}", db.address, db.port))
        .header("x-clickhouse-user", &db.user)
        .header("x-clickhouse-key", &db.password)
        .body(Full::new(Bytes::from(sql.to_owned())))
        .map_err(err)?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(io))
        .await
        .map_err(err)?;
    // Ends when this query's sender and body drop: server sees that and stops.
    tauri::async_runtime::spawn(connection);
    let mut response = sender.send_request(request).await.map_err(err)?;
    let mut failed = !response.status().is_success();

    let mut left = Vec::new();
    let mut named = false;
    while let Some(frame) = response.frame().await {
        let frame = match frame {
            // Cut off by the server after its error.
            Err(_) if failed => break,
            frame => frame.map_err(err)?,
        };
        let Ok(data) = frame.into_data() else {
            continue;
        };
        left.extend_from_slice(&data);
        if failed {
            if left.len() > 64 << 10 {
                break;
            }
            continue;
        }
        while let Some(end) = left.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = left.drain(..=end).collect();
            let Ok(values) = serde_json::from_slice::<Vec<Value>>(&line) else {
                // Failed halfway: rest is the error, as text. More of it may be on its way.
                failed = true;
                left.splice(0..0, line);
                break;
            };
            let row: Row = values.into_iter().map(json_text).collect();
            if !named {
                named = true;
                out.start(row.into_iter().flatten().collect());
            } else if !out.push(row) {
                return Ok(());
            }
        }
    }
    let rest = String::from_utf8_lossy(&left).trim().to_owned();
    if !failed && rest.is_empty() {
        return Ok(());
    }
    // Halfway errors since 25.11: marker, tag, error, size and tag, marker.
    let lines: Vec<&str> = rest.lines().collect();
    match lines.get(2..lines.len().saturating_sub(2)) {
        Some(error) if lines[0] == "__exception__" => Err(error.join("\n")),
        _ if rest.is_empty() => Err(format!("The server answered {}.", response.status())),
        _ => Err(rest),
    }
}

fn json_text(value: Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(s) => Some(s),
        v => Some(v.to_string()),
    }
}

const SQLITE_NULL: &str = "~lynxterm null~";

/// sqlite3 on the machine that has the file. SQL is an argument, not stdin: there a line
/// starting with a dot would be a shell command (.shell, .output) even when read-only. Space
/// before it: `-- comment` first would be read as an option.
/// A view in someone else's file can call edit(), which runs a program, even with -readonly.
/// trusted_schema off refuses that. sqlite3 before 3.31 lacks it and ignores the pragma
/// silently, so such a one is refused. -safe is no help: 3.39 lets edit() through.
/// ponytail: several SELECTs at once come out as one list; split statements if that matters.
fn sqlite_script(db: &Database, sql: &str) -> Result<String, String> {
    if sql.trim_start().starts_with('.') {
        return Err("Dot commands don't run here, only SQL.".into());
    }
    let path = db.database.trim();
    let file = quote(&match path.starts_with('-') {
        true => format!("./{path}"),
        false => path.to_owned(),
    });
    let readonly = if db.writes { "" } else { "-readonly " };
    let sql = quote(&format!(" {sql}"));
    let run = "sqlite3 -init /dev/null -cmd 'pragma trusted_schema = off'";
    Ok(format!(
        "command -v sqlite3 >/dev/null || {{ echo 'sqlite3 is not installed there.'; exit 1; }}\n\
         [ -f {file} ] || {{ echo 'No such file.'; exit 1; }}\n\
         [ \"$({run} :memory: 'pragma trusted_schema' 2>&1)\" = 0 ] || \
         {{ echo 'sqlite3 there is older than 3.31. It would let a hostile file run programs.'; exit 1; }}\n\
         {{ {run} {readonly}-bail -ascii -header -nullvalue '{SQLITE_NULL}' -cmd '.timeout 3000' \
         {file} {sql} 2>&1; printf '\\035%s' \"$?\"; }} | head -c {MAX_BYTES}\n"
    ))
}

fn sqlite_rows(text: &str, out: &mut Rows) -> Result<(), String> {
    // No status: head cut it.
    let (body, status) = text.rsplit_once('\x1d').unwrap_or((text, ""));
    if !matches!(status, "0" | "") {
        let said = body.rsplit('\x1e').next().unwrap_or_default().trim();
        return Err(said.to_owned());
    }
    let mut lines: Vec<&str> = body.split('\x1e').collect();
    lines.pop(); // After last separator: nothing, or half a row.
    let mut lines = lines.into_iter().map(|l| l.split('\x1f'));
    if let Some(names) = lines.next() {
        out.start(names.map(str::to_owned).collect());
    }
    for line in lines {
        if !out.push(
            line.map(|v| (v != SQLITE_NULL).then(|| v.to_owned()))
                .collect(),
        ) {
            break;
        }
    }
    out.capped |= status.is_empty();
    Ok(())
}

/// As `ssh::exec_status`, on this machine.
fn local_sh(script: &str) -> std::io::Result<(u32, String)> {
    let out = Command::new("sh")
        .args(["-c", script])
        .stdin(Stdio::null())
        .output()?;
    let status = out.status.code().unwrap_or(1).cast_unsigned();
    Ok((status, String::from_utf8_lossy(&out.stdout).into_owned()))
}

impl Db {
    async fn open(vault: &Vault, saved: Database, host_password: &str) -> Result<Self, String> {
        let ssh = match saved.host_id.as_str() {
            "" => None,
            host => Some(ssh::connect_saved(vault, host, host_password).await?.1),
        };
        let conn = match saved.engine.as_str() {
            "postgres" | "cockroach" => postgres(ssh.as_ref(), &saved).await?,
            "mysql" | "mariadb" => mysql(ssh.as_ref(), &saved).await?,
            "clickhouse" => {
                let mut out = Rows::new(1);
                // Only `select 1` ever decides this: a user's own query must not turn
                // read-only off by failing the same way.
                match clickhouse(ssh.as_ref(), &saved, false, "select 1", &mut out).await {
                    Ok(()) => Conn::ClickHouse(false),
                    Err(e) if e.contains("in readonly mode") => Conn::ClickHouse(true),
                    Err(e) => return Err(e),
                }
            }
            "sqlite" => Conn::Sqlite,
            _ => return Err("This engine needs a newer Lynxterm.".into()),
        };
        let db = Self { saved, ssh, conn };
        db.query("select 1", &mut Rows::new(1)).await?;
        Ok(db)
    }

    async fn query(&self, sql: &str, out: &mut Rows) -> Result<(), String> {
        let ssh = self.ssh.as_ref();
        if ssh.is_some_and(|s| s.is_closed()) {
            return Err(format!("{LOST} The SSH tunnel closed."));
        }
        match &self.conn {
            Conn::Postgres(client) => {
                let client = client.lock().await;
                if self.saved.writes {
                    return self.postgres_rows(&client, sql, out).await;
                }
                // Session default alone: a function behind someone's view can switch it off.
                self.postgres_read(&client, sql, out).await
            }
            Conn::MySql(conn) => {
                let mut conn = conn.lock().await;
                if self.saved.writes {
                    return mysql_rows(&mut conn, sql, out).await;
                }
                // As above. Session default too: DDL commits first, then goes by that.
                let sql = format!(
                    "set session transaction read only; start transaction read only; {sql}"
                );
                let ran = mysql_rows(&mut conn, &sql, out).await;
                let _ = conn.query_drop("commit").await;
                ran
            }
            Conn::ClickHouse(plain) => clickhouse(ssh, &self.saved, *plain, sql, out).await,
            Conn::Sqlite => {
                let script = sqlite_script(&self.saved, sql)?;
                let (status, text) = match ssh {
                    Some(ssh) => ssh::exec_status(ssh, &script).await?,
                    None => tauri::async_runtime::spawn_blocking(move || local_sh(&script))
                        .await
                        .map_err(err)?
                        .map_err(|e| format!("Couldn't run sh here: {e}"))?,
                };
                match status {
                    0 => sqlite_rows(&text, out),
                    _ => Err(text.trim().to_owned()),
                }
            }
        }
    }

    /// In a read-only transaction, never left open.
    /// ponytail: SQL that says `commit; begin read write` itself still writes. Only a database
    /// user without write rights stops that.
    async fn postgres_read(
        &self,
        client: &tokio_postgres::Client,
        sql: &str,
        out: &mut Rows,
    ) -> Result<(), String> {
        // Default too: CockroachDB goes by that for create, alter and drop.
        let sql =
            format!("set default_transaction_read_only = on; begin read only; {sql}\n; commit");
        let ran = self.postgres_rows(client, &sql, out).await;
        if ran.is_err() || out.capped {
            let _ = client.batch_execute("rollback").await;
        }
        ran
    }

    async fn postgres_rows(
        &self,
        client: &tokio_postgres::Client,
        sql: &str,
        out: &mut Rows,
    ) -> Result<(), String> {
        let failed = |e| postgres_error(&e, sql);
        let mut stream = pin!(client.simple_query_raw(sql).await.map_err(failed)?);
        while let Some(message) = stream.try_next().await.map_err(failed)? {
            match message {
                SimpleQueryMessage::RowDescription(columns) => {
                    out.start(columns.iter().map(|c| c.name().to_owned()).collect())
                }
                SimpleQueryMessage::Row(row) => {
                    let row = (0..row.len()).map(|i| row.get(i).map(str::to_owned));
                    // With writes on, stopping would undo statements after this one.
                    if !out.push(row.collect()) && !self.saved.writes {
                        break;
                    }
                }
                SimpleQueryMessage::CommandComplete(n) => out.affected = Some(n),
                _ => {}
            }
        }
        if out.capped && !self.saved.writes {
            // Rest of a big table would still come through the tunnel.
            let cancel = async {
                if let Ok(io) = postgres_io(self.ssh.as_ref(), &self.saved).await {
                    let _ = client.cancel_token().cancel_query_raw(io, NoTls).await;
                }
            };
            // Read to its end: late cancel must not hit the next query. At the same time: unread
            // rows block the whole SSH connection, new channel included.
            let rest = async { while let Ok(Some(_)) = stream.try_next().await {} };
            let both = async { tokio::join!(cancel, rest) };
            let _ = timeout(Duration::from_secs(5), both).await;
        }
        Ok(())
    }
}

/// `database`: as in databases_list, or a draft being tested.
#[tauri::command]
pub async fn db_open(
    vault: State<'_, Vault>,
    databases: State<'_, Databases>,
    mut database: Database,
    host_password: String,
) -> Result<u32, String> {
    let vault_id = vault.id()?;
    fill_password(&vault, &mut database);
    let db = timeout(OPEN_WAIT, Db::open(&vault, database, &host_password))
        .await
        .map_err(|_| format!("No answer after {} seconds.", OPEN_WAIT.as_secs()))??;
    let id = databases.next.fetch_add(1, Ordering::Relaxed);
    // Inside vault lock: Lock clears it, or it was locked meanwhile and dropping disconnects.
    vault.with_same(&vault_id, |_| {
        databases.open.lock().unwrap().insert(id, Arc::new(db));
        Ok(())
    })?;
    Ok(id)
}

#[tauri::command]
pub fn db_close(databases: State<'_, Databases>, id: u32) {
    databases.open.lock().unwrap().remove(&id);
}

#[tauri::command]
pub async fn db_query(
    databases: State<'_, Databases>,
    id: u32,
    sql: String,
) -> Result<Rows, String> {
    let db = databases.get(id)?;
    let started = Instant::now();
    let mut out = Rows::new(MAX_ROWS);
    db.query(&sql, &mut out).await?;
    out.ms = started.elapsed().as_millis() as u64;
    Ok(out)
}

#[derive(Serialize)]
pub struct Schema {
    version: String,
    /// Schema (or database) unqualified names mean.
    current: String,
    /// schema, name, v or t, rows
    tables: Vec<Row>,
    /// schema, table, name, type, y if nullable, default, y if primary key
    columns: Vec<Row>,
    /// schema, table, column, schema, table, column it points to
    links: Vec<Row>,
    /// schema, table, name, definition
    indexes: Vec<Row>,
}

#[tauri::command]
pub async fn db_schema(databases: State<'_, Databases>, id: u32) -> Result<Schema, String> {
    databases.get(id)?.schema().await
}

impl Db {
    async fn schema(&self) -> Result<Schema, String> {
        let [server, tables, columns, links, indexes] = catalog(&self.saved.engine);
        // Own connection when writes are on: a transaction left open there would end with ours.
        let own = match &self.conn {
            Conn::Postgres(_) if self.saved.writes => {
                let mut saved = self.saved.clone();
                saved.writes = false;
                Some(postgres(self.ssh.as_ref(), &saved).await?)
            }
            _ => None,
        };
        let conn = own.as_ref().unwrap_or(&self.conn);
        let read = async |sql: &str| {
            if sql.is_empty() {
                return Ok(Vec::new());
            }
            let mut out = Rows::new(MAX_CATALOG);
            // Own LIMIT: MySQL session has a lower one.
            let sql = format!("{sql} limit {MAX_CATALOG}");
            match conn {
                // Someone else's function or operator in `public` can fit better than the built-in
                // one. It would run with our rights, just by opening the tab.
                Conn::Postgres(client) => {
                    let sql = format!("set local search_path = pg_catalog; {sql}");
                    let client = client.lock().await;
                    self.postgres_read(&client, &sql, &mut out).await?;
                }
                _ => self.query(&sql, &mut out).await?,
            }
            Ok::<_, String>(out.rows)
        };
        let columns = match read(columns).await {
            // One broken view fails all. Then tables only.
            Err(_) if self.saved.engine == "sqlite" => {
                read(&columns.replace("in ('table', 'view')", "= 'table'")).await?
            }
            rows => rows?,
        };
        // Current schema: the one queries run in this tab see.
        let mut out = Rows::new(1);
        self.query(server, &mut out).await?;
        let mut server = out.rows.pop().unwrap_or_default().into_iter();
        let mut next = || server.next().flatten().unwrap_or_default();
        Ok(Schema {
            version: next(),
            current: next(),
            tables: read(tables).await?,
            columns,
            // Extras: a locked-down user may lack rights to these.
            links: read(links).await.unwrap_or_default(),
            indexes: read(indexes).await.unwrap_or_default(),
        })
    }
}

const MAX_CATALOG: usize = 50_000;

/// server and current schema, tables, columns, links, indexes. Row shapes as in `Schema`.
fn catalog(engine: &str) -> [&'static str; 5] {
    match engine {
        "postgres" => PG,
        "cockroach" => [PG[0], COCKROACH_TABLES, PG[2], PG[3], PG[4]],
        "mysql" | "mariadb" => MYSQL,
        "clickhouse" => CLICKHOUSE,
        _ => SQLITE,
    }
}

const PG: [&str; 5] = [
    "select pg_catalog.version(), pg_catalog.current_schema()",
    "select n.nspname, c.relname, case when c.relkind in ('v', 'm') then 'v' else 't' end,
       case when c.reltuples >= 0 then c.reltuples::int8 end
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p', 'v', 'm', 'f') and c.relispartition is not true
       and n.nspname not in ('information_schema', 'crdb_internal') and n.nspname not like 'pg\\_%'
     order by 1, 2",
    "select n.nspname, c.relname, a.attname,
       case when t.typelem <> 0 and t.typname like '\\_%' then substr(t.typname, 2) || '[]'
         else t.typname end,
       case when a.attnotnull then '' else 'y' end, pg_get_expr(d.adbin, d.adrelid),
       case when exists (select 1 from pg_constraint k
         where k.conrelid = c.oid and k.contype = 'p' and a.attnum = any (k.conkey))
         then 'y' else '' end
     from pg_attribute a join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace join pg_type t on t.oid = a.atttypid
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and c.relispartition is not true
       and n.nspname not in ('information_schema', 'crdb_internal') and n.nspname not like 'pg\\_%'
     order by 1, 2, a.attnum",
    "select n.nspname, c.relname, a.attname, fn.nspname, fc.relname, fa.attname
     from (select conrelid, confrelid, unnest(conkey) as col, unnest(confkey) as fcol
         from pg_constraint where contype = 'f') k
       join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.col
       join pg_class fc on fc.oid = k.confrelid join pg_namespace fn on fn.oid = fc.relnamespace
       join pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = k.fcol
     where c.relispartition is not true
     order by 1, 2, 3",
    "select schemaname, tablename, indexname, indexdef from pg_indexes
     where schemaname not in ('information_schema', 'crdb_internal')
       and schemaname not like 'pg\\_%'
     order by 1, 2, 3",
];

/// pg_class holds no row counts there.
const COCKROACH_TABLES: &str = "select schema_name, table_name,
       case when type in ('view', 'materialized view') then 'v' else 't' end, estimated_row_count
     from [show tables] where type <> 'sequence' order by 1, 2";

const MYSQL: [&str; 5] = [
    "select version(), database()",
    "select table_schema, table_name, if(table_type like '%VIEW', 'v', 't'), table_rows
     from information_schema.tables
     where table_schema not in ('information_schema', 'mysql', 'performance_schema', 'sys')
     order by 1, 2",
    "select table_schema, table_name, column_name, column_type, if(is_nullable = 'YES', 'y', ''),
       column_default, if(column_key = 'PRI', 'y', '')
     from information_schema.columns
     where table_schema not in ('information_schema', 'mysql', 'performance_schema', 'sys')
     order by 1, 2, ordinal_position",
    "select table_schema, table_name, column_name,
       referenced_table_schema, referenced_table_name, referenced_column_name
     from information_schema.key_column_usage where referenced_table_name is not null
     order by 1, 2, 3",
    "select table_schema, table_name, index_name,
       concat(if(max(non_unique) = 0, 'unique (', '('),
         group_concat(column_name order by seq_in_index separator ', '), ')')
     from information_schema.statistics
     where table_schema not in ('information_schema', 'mysql', 'performance_schema', 'sys')
     group by 1, 2, 3 order by 1, 2, 3",
];

const CLICKHOUSE: [&str; 5] = [
    "select version(), currentDatabase()",
    "select database, name, if(engine like '%View', 'v', 't'), total_rows from system.tables
     where database not in ('system', 'INFORMATION_SCHEMA', 'information_schema')
       and not is_temporary order by 1, 2",
    "select database, table, name, type, if(type like 'Nullable%', 'y', ''),
       nullIf(default_expression, ''), if(is_in_primary_key, 'y', '')
     from system.columns
     where database not in ('system', 'INFORMATION_SCHEMA', 'information_schema')
     order by database, table, position",
    "",
    "select database, table, name, concat(type, ' (', expr, ')')
     from system.data_skipping_indices order by 1, 2, 3",
];

const SQLITE: [&str; 5] = [
    "select 'SQLite ' || sqlite_version(), 'main'",
    "select 'main', name, case type when 'view' then 'v' else 't' end, null from sqlite_master
     where type in ('table', 'view') and name not like 'sqlite\\_%' escape '\\' order by 2",
    "select 'main', m.name, p.name, lower(p.type), case when p.\"notnull\" then '' else 'y' end,
       p.dflt_value, case when p.pk then 'y' else '' end
     from sqlite_master m join pragma_table_info(m.name) p
     where m.type in ('table', 'view') and m.name not like 'sqlite\\_%' escape '\\'
     order by 2, p.cid",
    "select 'main', m.name, f.\"from\", 'main', f.\"table\", coalesce(f.\"to\",
       (select name from pragma_table_info(f.\"table\") where pk = 1))
     from sqlite_master m join pragma_foreign_key_list(m.name) f where m.type = 'table'
     order by 2, 3",
    "select 'main', m.name, i.name, case when i.\"unique\" then 'unique (' else '(' end ||
       (select group_concat(name, ', ') from pragma_index_info(i.name)) || ')'
     from sqlite_master m join pragma_index_list(m.name) i where m.type = 'table' order by 2, 3",
];

#[cfg(test)]
mod tests {
    use super::*;

    fn cells(rows: &Rows) -> Vec<Vec<&str>> {
        let mut all = Vec::new();
        for row in &rows.rows {
            all.push(row.iter().map(|v| v.as_deref().unwrap_or("NULL")).collect());
        }
        all
    }

    #[test]
    fn database_without_the_field_is_read_only() {
        let d: Database = serde_json::from_str(r#"{"engine":"postgres","later":1}"#).unwrap();
        assert!(!d.writes);
        assert!(serde_json::to_string(&d).unwrap().contains("later"));
    }

    #[test]
    fn sqlite_output() {
        let mut out = Rows::new(2);
        let text = format!("id\x1fname\x1e1\x1fa\nb\x1e2\x1f{SQLITE_NULL}\x1e3\x1fc\x1e\x1d0");
        sqlite_rows(&text, &mut out).unwrap();
        assert_eq!(out.columns, ["id", "name"]);
        assert_eq!(cells(&out), [["1", "a\nb"], ["2", "NULL"]]);
        assert!(out.capped);
        // Cut by head: half a row dropped.
        let mut out = Rows::new(9);
        sqlite_rows("id\x1e1\x1e2", &mut out).unwrap();
        assert_eq!((cells(&out), out.capped), (vec![vec!["1"]], true));
        let e = sqlite_rows("id\x1e1\x1eError: no such table: x\n\x1d1", &mut out);
        assert_eq!(e.unwrap_err(), "Error: no such table: x");
        for sql in [".shell id", "\n .output /tmp/x"] {
            assert!(sqlite_script(&Database::default(), sql).is_err(), "{sql}");
        }
    }

    #[tokio::test]
    async fn sqlite_file_from_a_stranger() {
        if Command::new("sqlite3").arg("-version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("lynxterm-db-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (file, ran) = (dir.join("x.db"), dir.join("ran"));
        let sql = format!(
            "create table t(a); insert into t values (1);
             create view v as select edit('x', 'touch {}; true') as a;",
            ran.display()
        );
        let made = Command::new("sqlite3").arg(&file).arg(sql).status();
        assert!(made.unwrap().success());
        let saved = Database {
            engine: "sqlite".into(),
            database: file.display().to_string(),
            ..Default::default()
        };
        for writes in [false, true] {
            let saved = Database {
                writes,
                ..saved.clone()
            };
            let db = Db::open(&Vault::default(), saved, "").await.unwrap();
            assert!(run(&db, "select * from v").await.is_err());
            let rows = run(&db, "-- first\nselect * from t").await.unwrap();
            assert_eq!(cells(&rows), [["1"]]);
            let schema = db.schema().await.unwrap();
            assert_eq!((schema.tables.len(), schema.columns.len()), (2, 1));
        }
        let safe = !ran.exists();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(safe, "a view ran a program");
    }

    /// Stands in for a ClickHouse server: one request, one canned answer.
    async fn clickhouse_says(status: &str, body: &str) -> (Result<(), String>, Rows, String) {
        let (near, mut far) = tokio::io::duplex(1 << 16);
        let answer = format!(
            "HTTP/1.1 {status}\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let server = tokio::spawn(async move {
            let mut asked = vec![0; 1 << 16];
            let n = far.read(&mut asked).await.unwrap();
            for part in answer.as_bytes().chunks(9) {
                let _ = far.write_all(part).await; // Capped: gone already.
                tokio::task::yield_now().await;
            }
            String::from_utf8_lossy(&asked[..n]).into_owned()
        });
        let mut out = Rows::new(2);
        let db = Database {
            password: "secret".into(),
            ..Default::default()
        };
        let ran = clickhouse_on(Box::new(near), &db, false, "select 1", &mut out).await;
        (ran, out, server.await.unwrap())
    }

    #[tokio::test]
    async fn clickhouse_output() {
        let body = "[\"id\",\"v\"]\n[\"18446744073709551615\",null]\n[7,[1,\"a\"]]\n[8,0]\n";
        let (ran, out, asked) = clickhouse_says("200 OK", body).await;
        ran.unwrap();
        assert_eq!(
            cells(&out),
            [["18446744073709551615", "NULL"], ["7", "[1,\"a\"]"]]
        );
        assert!(out.capped);
        assert!(asked.contains("readonly=1") && !asked.lines().next().unwrap().contains("secret"));

        let halfway = "[\"id\"]\n[1]\nCode: 159. DB::Exception: Timeout\n";
        let (ran, ..) = clickhouse_says("200 OK", halfway).await;
        assert_eq!(ran.unwrap_err(), "Code: 159. DB::Exception: Timeout");
        let halfway = "[\"id\"]\n[1]\n\r\n__exception__\r\ntagtag\r\nCode: 395. Oh\nno\n\
                       17 tagtag\r\n__exception__\r\n";
        let (ran, ..) = clickhouse_says("200 OK", halfway).await;
        assert_eq!(ran.unwrap_err(), "Code: 395. Oh\nno");
        let (ran, ..) = clickhouse_says("502 Bad Gateway", "").await;
        assert_eq!(ran.unwrap_err(), "The server answered 502 Bad Gateway.");
        let (ran, ..) = clickhouse_says("404 Not Found", "Code: 60. Unknown table").await;
        assert_eq!(ran.unwrap_err(), "Code: 60. Unknown table");
    }

    /// Against real servers, on a scratch database: it creates and drops tables there.
    /// LYNXTERM_DBS='[{"engine":"postgres","address":"127.0.0.1","port":5432,...}]' \
    ///   cargo test live -- --ignored --nocapture
    #[tokio::test]
    #[ignore = "needs servers"]
    async fn live() {
        let dbs: Vec<Database> =
            serde_json::from_str(&std::env::var("LYNXTERM_DBS").unwrap()).unwrap();
        for mut db in dbs {
            println!("== {} {}:{}", db.engine, db.address, db.port);
            check(&Vault::default(), &mut db).await;
        }
    }

    async fn run(db: &Db, sql: &str) -> Result<Rows, String> {
        let mut out = Rows::new(MAX_ROWS);
        db.query(sql, &mut out).await.map(|()| out)
    }

    /// What someone with few rights can leave in a database for a visitor to run.
    async fn keeps_read_only(vault: &Vault, saved: &Database, db: &Db) {
        let writer = Database {
            writes: true,
            ..saved.clone()
        };
        let writer = Db::open(vault, writer, "").await.unwrap();
        let mysql = matches!(db.conn, Conn::MySql(_));
        let off = match (mysql, saved.engine.as_str()) {
            (true, _) => "set session transaction read write",
            (_, "postgres") => {
                let _ = run(&writer, "drop operator public.!~~ (name, name)").await;
                for sql in [
                    "create or replace function lynx_off(name, name) returns boolean \
                     language plpgsql as $$ begin raise exception 'planted code ran'; end $$",
                    "create operator public.!~~ \
                     (leftarg = name, rightarg = name, procedure = lynx_off)",
                ] {
                    run(&writer, sql).await.unwrap();
                }
                "select set_config('default_transaction_read_only', 'off', false)"
            }
            _ => "set default_transaction_read_only = off",
        };
        run(db, off).await.unwrap();
        for sql in ["delete from lynx_users", "drop view lynx_view"] {
            let e = run(db, sql).await.map(|_| ()).expect_err(sql);
            assert!(e.to_lowercase().contains("read"), "{sql}: {e}");
        }
        db.schema().await.unwrap();
        // Reading tables must not end what the user began.
        run(&writer, "begin").await.unwrap();
        run(&writer, "delete from lynx_users").await.unwrap();
        writer.schema().await.unwrap();
        run(&writer, "rollback").await.unwrap();
        let left = run(db, "select count(*) from lynx_users").await.unwrap();
        assert_eq!(cells(&left), [["2"]]);
        if saved.engine == "postgres" {
            let sql = "drop operator public.!~~ (name, name)";
            run(&writer, sql).await.unwrap();
        }
    }

    /// No foreign keys, unique indexes or transactions there.
    async fn check_clickhouse(vault: &Vault, saved: &mut Database, db: &Db) {
        for sql in [
            "drop view if exists lynx_view",
            "drop table if exists lynx_t",
            "create table lynx_t (id UInt64, price Decimal(38, 20), note Nullable(String), \
             tags Array(String), at DateTime64(3, 'UTC') default 0, x Float64, \
             index lynx_note note type minmax) engine = MergeTree order by id",
            "create view lynx_view as select id from lynx_t",
            "insert into lynx_t (id, price, note, tags, x) values \
             (18446744073709551615, 1.00000000000000000001, null, ['a', 'it\\'s'], nan), \
             (1, 2, 'two\\nlines', [], 0.5)",
        ] {
            run(db, sql).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
        }
        // Fails after rows were sent.
        let sql = "select repeat('x', 5000), throwIf(number = 800, 'halfway') from numbers(900) \
                   settings max_block_size = 10, output_format_parallel_formatting = 0";
        let e = run(db, sql).await.map(|_| ()).unwrap_err();
        assert!(e.starts_with("Code: 395. DB::Exception: halfway"), "{e}");
        assert!(!e.contains("__exception__"), "{e}");

        saved.writes = false;
        let db = Db::open(vault, saved.clone(), "").await.unwrap();
        let rows = run(&db, "select * from lynx_t order by id").await.unwrap();
        assert_eq!(rows.columns, ["id", "price", "note", "tags", "at", "x"]);
        let at = "1970-01-01 00:00:00.000";
        assert_eq!(
            cells(&rows),
            [
                ["1", "2", "two\nlines", "[]", at, "0.5"],
                [
                    "18446744073709551615",
                    "1.00000000000000000001",
                    "NULL",
                    "[\"a\",\"it's\"]",
                    at,
                    "nan"
                ]
            ]
        );
        for sql in [
            "insert into lynx_t (id) values (2)",
            "alter table lynx_t delete where 1",
            "truncate table lynx_t",
            "create table lynx_no (id Int8) engine = Memory",
            "drop view lynx_view",
            "insert into function file('lynx.csv') select 1",
            "system flush logs",
            "set readonly = 0",
            "select 1 settings readonly = 0",
        ] {
            let e = run(&db, sql).await.map(|_| ()).expect_err(sql);
            assert!(e.to_lowercase().contains("readonly"), "{sql}: {e}");
        }
        for sql in ["select 1 as n -- last", "select 1 as n;"] {
            assert_eq!(cells(&run(&db, sql).await.unwrap()), [["1"]], "{sql}");
        }
        let e = run(&db, "select nope from lynx_t").await.map(|_| ());
        assert!(e.unwrap_err().contains("nope"));
        let started = Instant::now();
        let many = run(&db, "select number as lynx_many from system.numbers");
        let many = many.await.unwrap();
        assert_eq!((many.rows.len(), many.capped), (MAX_ROWS, true));
        println!("capped after {:?}", started.elapsed());
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let sql = "select count() from system.processes \
                   where query like '%lynx_many%' and query not like '%processes%'";
        assert_eq!(cells(&run(&db, sql).await.unwrap()), [["0"]], "still runs");

        let schema = db.schema().await.unwrap();
        println!("version {:?} current {:?}", schema.version, schema.current);
        for rows in [&schema.tables, &schema.columns, &schema.indexes] {
            let ours = |r: &&Row| r[1].as_deref().unwrap().starts_with("lynx_");
            assert_ne!(rows.iter().filter(ours).count(), 0);
            for row in rows.iter().filter(ours) {
                println!("{row:?}");
            }
        }
    }

    async fn check(vault: &Vault, saved: &mut Database) {
        saved.writes = true;
        let mut opened = Db::open(vault, saved.clone(), "").await;
        if let Err(e) = &opened
            && let Some(cert) = e.strip_prefix("unknown-cert:")
        {
            println!("trusting {cert}");
            saved.cert = cert[..64].into();
            opened = Db::open(vault, saved.clone(), "").await;
        }
        let db = opened.unwrap();
        if saved.engine == "clickhouse" {
            return check_clickhouse(vault, saved, &db).await;
        }
        let sqlite = saved.engine == "sqlite";
        let (big, series) = match saved.engine.as_str() {
            "mysql" | "mariadb" | "sqlite" => (
                "bigint",
                "with recursive s(n) as (select 1 union all select n + 1 from s where n < 900) \
                 select a.n, b.n from s a cross join s b",
            ),
            _ => ("int8", "select * from generate_series(1, 5000000)"),
        };
        for sql in [
            "drop view if exists lynx_view",
            "drop table if exists lynx_users",
            "drop table if exists lynx_teams",
            &format!("create table lynx_teams (id {big} primary key, name varchar(20))"),
            &format!(
                "create table lynx_users (id {big} primary key, email varchar(40) not null, \
                 team_id {big}, score decimal(20, 10) default 0, \
                 foreign key (team_id) references lynx_teams (id))"
            ),
            "create unique index lynx_email on lynx_users (email)",
            "create view lynx_view as select id from lynx_users",
            "insert into lynx_teams values (9007199254740993, 'core')",
        ] {
            run(&db, sql).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
        }
        let sql = "insert into lynx_users values (1, 'a@b.c', 9007199254740993, 1.0000000001), \
                   (2, 'it''s', null, null)";
        let wrote = run(&db, sql).await.unwrap();
        assert!(sqlite || wrote.affected == Some(2), "{:?}", wrote.affected);

        saved.writes = false;
        let db = Db::open(vault, saved.clone(), "").await.unwrap();
        let sql = "select id, team_id, email from lynx_users order by id";
        let rows = run(&db, sql).await.unwrap();
        assert_eq!(rows.columns, ["id", "team_id", "email"]);
        assert_eq!(
            cells(&rows),
            [["1", "9007199254740993", "a@b.c"], ["2", "NULL", "it's"]]
        );
        assert!(!rows.capped);
        for sql in [
            "insert into lynx_teams values (2, 'x')",
            "update lynx_users set email = 'x' where id = 1",
            "delete from lynx_users",
            "create table lynx_no (id int)",
            "drop view lynx_view",
        ] {
            let e = run(&db, sql).await.map(|_| ()).expect_err(sql);
            assert!(e.to_lowercase().contains("read"), "{sql}: {e}");
        }
        for sql in ["select 1 as n -- last", "select 1 as n;"] {
            assert_eq!(cells(&run(&db, sql).await.unwrap()), [["1"]], "{sql}");
        }
        if !sqlite {
            keeps_read_only(vault, saved, &db).await;
        }
        println!(
            "error: {:?}",
            run(&db, "select 1,\n nope from lynx_users")
                .await
                .map(|_| ())
        );
        let started = Instant::now();
        let many = run(&db, series).await.unwrap();
        assert_eq!((many.rows.len(), many.capped), (MAX_ROWS, true));
        println!("capped after {:?}", started.elapsed());
        assert_eq!(cells(&run(&db, "select 7 as n").await.unwrap()), [["7"]]);
        let late = "select 1 as a; select nope from lynx_users";
        assert!(run(&db, late).await.is_err());
        if !sqlite {
            let two = run(&db, "select 1 as a; select 2 as b").await.unwrap();
            assert_eq!(
                (two.columns.join(","), cells(&two)),
                ("b".into(), vec![vec!["2"]])
            );
        }

        let schema = db.schema().await.unwrap();
        println!("version {:?} current {:?}", schema.version, schema.current);
        for (what, rows) in [
            ("table", &schema.tables),
            ("column", &schema.columns),
            ("link", &schema.links),
            ("index", &schema.indexes),
        ] {
            let ours = rows
                .iter()
                .filter(|r| r[1].as_deref().unwrap().starts_with("lynx_"));
            for row in ours {
                println!("{what}: {row:?}");
            }
        }
        assert!(
            schema
                .links
                .iter()
                .any(|l| l[4].as_deref() == Some("lynx_teams"))
        );
    }
}
