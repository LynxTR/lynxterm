use serde::{Deserialize, Serialize};
use tauri::State;

use crate::vault::{Vault, ensure_id};

pub const KIND: &str = "password";

#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Password {
    id: String,
    name: String,
    username: String,
    url: String,
    note: String,
    /// Never in passwords_list; only password_reveal. Empty on save keeps stored one.
    #[serde(skip_serializing_if = "String::is_empty")]
    password: String,
    /// passwords_list only, instead of password.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    has_password: bool,
    /// Fields from newer app versions. Kept: older app's save can't drop them.
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

/// No scheme typed: https. Anything but http(s) refused.
fn web_link(url: &str) -> Result<String, String> {
    let url = url.trim();
    let url = match url.contains("://") {
        true => url.to_owned(),
        false => format!("https://{url}"),
    };
    match reqwest::Url::parse(&url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some() => Ok(u.into()),
        _ => Err("Only web links open from here".into()),
    }
}

#[tauri::command]
pub fn passwords_list(vault: State<'_, Vault>) -> Result<Vec<Password>, String> {
    let items = vault.with(|v| v.list::<Password>(KIND))?;
    Ok(items
        .into_iter()
        .map(|(id, p)| Password {
            id,
            has_password: !p.password.is_empty(),
            password: String::new(),
            ..p
        })
        .collect())
}

#[tauri::command]
pub fn password_save(vault: State<'_, Vault>, mut password: Password) -> Result<String, String> {
    let fresh = password.id.is_empty();
    ensure_id(&mut password.id)?;
    if !fresh && password.password.is_empty() {
        // Frontend never has it.
        let old = vault.with(|v| v.get_kind::<Password>(&password.id, KIND));
        password.password = old.map(|old| old.password).unwrap_or_default();
    }
    password.has_password = false;
    vault.with(|v| v.put(&password.id, KIND, &password))?;
    Ok(password.id)
}

/// Only path a saved password reaches frontend.
#[tauri::command]
pub fn password_reveal(vault: State<'_, Vault>, id: String) -> Result<String, String> {
    Ok(vault.with(|v| v.get_kind::<Password>(&id, KIND))?.password)
}

/// Link read from vault, not webview.
#[tauri::command]
pub fn password_open(vault: State<'_, Vault>, id: String) -> Result<(), String> {
    let p = vault.with(|v| v.get_kind::<Password>(&id, KIND))?;
    crate::onboarding::open_in_browser(&web_link(&p.url)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{FAST, create};

    #[test]
    fn password_stays_in_the_vault_unless_revealed() {
        use tauri::Manager;
        let path = std::env::temp_dir().join(format!("lynxterm-pw-{}.json", std::process::id()));
        let app = tauri::test::mock_builder()
            .manage(Vault::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let vault = app.state::<Vault>();
        let (mut open, _) = create(path.clone(), "correct horse battery", FAST).unwrap();
        open.put(
            "h1",
            "host",
            &serde_json::json!({ "password": "host secret" }),
        )
        .unwrap();
        vault.set(open).unwrap();

        let id = password_save(
            vault.clone(),
            Password {
                name: "Mail".into(),
                password: "hunter2".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let mut listed = passwords_list(vault.clone()).unwrap().pop().unwrap();
        assert!(listed.password.is_empty() && listed.has_password);
        assert!(!serde_json::to_string(&listed).unwrap().contains("hunter2"));

        listed.name = "Mail, renamed".into();
        password_save(vault.clone(), listed).unwrap();
        assert_eq!(password_reveal(vault.clone(), id).unwrap(), "hunter2");
        assert!(password_reveal(vault, "h1".into()).is_err());

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn only_web_links_open() {
        assert_eq!(web_link(" example.com ").unwrap(), "https://example.com/");
        assert!(web_link("http://192.168.1.1:8080/admin").is_ok());
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ssh://host",
            "",
        ] {
            assert!(web_link(url).is_err(), "{url}");
        }
    }
}
