# Upgrading to Lynxterm 2.0

2.0 adds passwords, notes with images, and several vaults on one device, picked on the lock screen. Hosts, keys and everything else carry over as they are.

## Do you need to do anything?

| Your setup                     | What to do                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Vault on this device only      | Install 2.0. Nothing else.                                                                                    |
| Synced through your own Worker | Install 2.0 on each device. Connect R2 to your Worker when you want images in notes (below).                  |
| New install                    | Follow setup in the app. It has a Turn on R2 step before Deploy, and the Deploy button creates the R2 bucket. |

Without R2, your Worker keeps syncing everything it does today: hosts, keys, snippets, history, and the new passwords and text notes. Only images wait. In a note, the Add image tile is replaced by "Connect R2 to add images", and Settings -> Sync shows Images: Not connected.

Devices can update one at a time. A device still on 0.4 keeps the passwords and notes it can't show yet, untouched, and shows them once it updates.

## Connect R2 to a Worker deployed before 2.0

You need your Cloudflare account and the GitHub repository the Deploy button created for you. If you don't remember which repository that is, open your Worker on Cloudflare (Workers & Pages), then Settings. The Build section names it.

1. **Turn on R2.** In the Cloudflare dashboard, open R2 Object Storage and follow the steps to turn it on. R2 is free up to 10 GB of storage, 1 million uploads and 10 million downloads a month. Cloudflare may ask for a payment method even on the free tier.
2. **Create the bucket.** In R2, choose Create bucket, name it `lynxterm-blobs`, and keep the default location.
3. **Update the Worker.** In your GitHub repository:
   - Replace `src/index.ts` with the latest [`apps/vault-worker/src/index.ts`](../apps/vault-worker/src/index.ts).
   - In `wrangler.jsonc`, add this line next to `d1_databases`. Add the line rather than replacing the file, so the names in your copy stay as they are.

     ```jsonc
     "r2_buckets": [{ "binding": "BLOBS", "bucket_name": "lynxterm-blobs" }],
     ```

   - Commit to your main branch. Cloudflare deploys it in a minute or two.

4. **Check in Lynxterm.** Open Settings -> Sync. Images should say Connected. If it doesn't yet, choose How to connect, then Check again.

Deployed with Wrangler from a clone of this repository instead? Pull, create the bucket as in step 2, then run `pnpm -C apps/vault-worker deploy`.

The same steps are in the app: Settings -> Sync -> Images -> How to connect.

## Rather not use R2?

Skip it. Everything except images keeps syncing, and you can connect R2 later. Images you add to a note on a vault that isn't synced stay on that device.

On a new install, the Deploy button fails while R2 is off. To deploy without it, remove the `r2_buckets` line from `wrangler.jsonc` in the repository the button created, and commit.

## How images are stored

- Each image is sealed on your device with your vault key (XChaCha20-Poly1305) before it's uploaded. R2 holds only ciphertext under a random id. The image's name and type live inside the note, which is encrypted like every other item.
- Up to 50 MB per image. Originals are kept as they are.
- An image added while offline uploads with the next sync. Images from your other devices download the first time you open their note, then stay on the device, still sealed.
- Removing an image, or deleting its note, removes it from R2 too, unless another note on that device uses it.
- Cloudflare can see each file's size and upload time, as it can for every vault item today.

## Other changes in 2.0

- **Lock stops everything from the vault.** Lock now closes terminals and stops port forwards, so the next vault you open starts clean.
- **Several vaults.** The lock screen has a vault menu with New local vault and Join a remote vault. Each synced vault needs its own Worker.
- **Removing a vault.** With more than one vault on the device, Settings -> Privacy removes only the open vault, and its images with it.
