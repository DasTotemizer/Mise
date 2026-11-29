# Install on Unraid

Mise needs two containers: PostgreSQL 16 and Mise itself.

## 1. PostgreSQL

In **Apps**, install **postgresql16** (the official `postgres:16` image is fine too).

- Set `POSTGRES_USER` to `mise`, `POSTGRES_DB` to `mise`, and `POSTGRES_PASSWORD` to a long random password. Letters and numbers only keeps the connection string simple (`openssl rand -hex 24` in the Unraid terminal).
- Keep the data path, for example `/mnt/user/appdata/postgres16`.

Use version 16. Mise's backups use the version 16 tools.

## 2. Mise

Until Mise is in Community Apps, add the template by hand:

1. In the Unraid terminal run:
   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-mise.xml \
     https://raw.githubusercontent.com/DasTotemizer/Mise/main/unraid/mise.xml
   ```
2. **Docker → Add Container**, choose the **mise** template and fill in:
   - `DATABASE_URL`: `postgres://mise:YOUR_PASSWORD@YOUR_UNRAID_IP:5432/mise`
   - `MISE_SECRET_KEY`: the output of `openssl rand -hex 32`. Save a copy in your password manager.
   - `PUBLIC_URL`: the address you will open Mise on, such as your Cloudflare Tunnel hostname.
   - Data: `/mnt/user/appdata/mise` (photos, uploads and backups go here).
3. Apply, then open the Web UI. The first visit asks you to create the household and your account.

The image is `ghcr.io/dastotemizer/mise:latest`. It is built by GitHub Actions whenever `main` changes. If the package is private on GitHub, make it public under the repository's **Packages** settings, or Unraid cannot pull it.

## 3. Reaching it from your phone

The app needs **https** for installing to the home screen, the camera barcode scanner and notifications. Your Cloudflare Tunnel already gives you that:

- In Cloudflare Zero Trust, add a public hostname (for example `mise.yourdomain`) pointing to `http://YOUR_UNRAID_IP:8080`.
- Set `PUBLIC_URL` to that https address.
- Optional but sensible: put a Cloudflare Access policy in front of it. If you do, bypass it for `/api/ha/*` so Home Assistant can still reach Mise, or point Home Assistant at the LAN address instead.

If you only use Mise on your home Wi-Fi over plain http, set `SECURE_COOKIES=false`. Scanning and notifications won't work without https.

## 4. On each phone

Open the address in Chrome, sign in, then use the menu's **Add to Home screen** (or the install prompt). To add the other people in the house, go to **Settings → Household → Invite** and send them the link.

## Forgotten password

```sh
docker exec -it Mise node dist/cli.js reset-password you@example.com "new password here"
```
