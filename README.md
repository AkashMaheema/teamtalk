# Team Talk (TT)

A free, self-hosted, TeamSpeak-style voice chat for gaming clans. No license fees and no slot limits.

- **Many clans, one server.** Each clan is its own isolated virtual server with its own channels, roles, bans and privilege keys, reachable on its own subdomain (`cod4.tt.example.com`, `apex.tt.example.com`).
- **Unlimited clients per clan** (or set any cap you like).
- **TeamSpeak 3 feel:** channel tree with drag-and-drop, sub-channels, passwords, moderated channels (talk power), whisper, poke, per-user volume (0-200%), one-time privilege keys, server groups, bans, push-to-talk, and a file browser per channel (files under 10 MB).
- **Runs anywhere:** Windows, macOS, Linux, Android (native apps via Tauri) and any modern browser (installable PWA).
- **Two interchangeable backends** you host yourself:
  - **Your own VM** (Azure, AWS, Oracle, Hetzner, any Ubuntu box), using a Node server and a mediasoup Opus voice relay.
  - **Cloudflare** (Workers, Durable Objects and the Realtime SFU), with no server to maintain.

> **Status:** the VM backend is the one that has been run and tested end to end. The Cloudflare backend compiles and type-checks, but has **not been exercised against a live Realtime SFU app yet**, so treat it as experimental.

---

## Contents

1. [Which backend should I use?](#1-which-backend-should-i-use)
2. [Option A: host on your own VM](#2-option-a-host-on-your-own-vm)
3. [Option B: host on Cloudflare](#3-option-b-host-on-cloudflare)
4. [First steps after install](#4-first-steps-after-install)
5. [Client apps (Windows, macOS, Linux, Android, web)](#5-client-apps)
6. [Moving clans between backends](#6-moving-clans-between-backends)
7. [Local development](#7-local-development)
8. [Project layout](#8-project-layout)

---

## 1. Which backend should I use?

| | **VM (recommended)** | **Cloudflare (experimental)** |
| :-- | :-- | :-- |
| Setup | One script on an Ubuntu VM | `wrangler deploy` |
| Cost | The VM price (free tiers exist, e.g. Oracle Always Free) | Cloudflare free tier (Realtime SFU includes 1,000 GB/month egress) |
| Voice path | Direct UDP/TCP to your VM (one port) | Through Cloudflare's edge |
| Clan subdomains | Any depth, automatic HTTPS (Caddy) | `clan.example.com` (one level, see notes) |
| Maintenance | You patch and monitor the VM | None |
| Proven | Yes | Not yet |

You can run both and compare them: the client shows live ping, jitter and packet loss under **Connections → Server Info**.

---

## 2. Option A: host on your own VM

### Requirements

- A Linux VM with a **public IPv4 address**, Ubuntu 22.04 or 24.04 recommended. 1 vCPU and 1 GB RAM is enough for small groups.
- Root (sudo) access.
- Open these **inbound ports** in the VM's firewall *and* in your cloud's network rules (Azure NSG, AWS Security Group, etc.):

| Port | Protocol | Purpose |
| :-- | :-- | :-- |
| 22 | TCP | SSH (restrict to your own IP) |
| 80 | TCP | HTTPS certificate issuing |
| 443 | TCP | Web app, WebSocket signaling |
| **40000** | **UDP and TCP** | **Voice audio** (one port serves every clan) |

> Voice will not work until port **40000 UDP** is reachable. The web UI, chat and channels work without it, which makes this the most common "it connects but I can't hear anyone" cause. Cloud providers block it by default.

### Quick start (no domain needed)

On the VM:

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/AkashMaheema/teamtalk.git
cd teamtalk
sudo bash deploy/deploy-ubuntu.sh
```

The script installs Node.js 24, pnpm and Caddy, builds the app into `/opt/team-talk`, and starts it as a `systemd` service called `team-talk`.

With no configuration it uses free [sslip.io](https://sslip.io) wildcard DNS, which maps any `name.<your-ip-with-dashes>.sslip.io` to your IP. For a VM at `203.0.113.7` you get:

- Starter clan: `https://cod4.203-0-113-7.sslip.io`
- Master admin panel: `https://admin.203-0-113-7.sslip.io`

Caddy fetches HTTPS certificates automatically the first time each address is opened. A new clan named `apex` instantly works at `https://apex.203-0-113-7.sslip.io`, with no DNS or restart needed.

### Use your own domain

1. In your DNS provider, create two records pointing at the VM's public IP:
   - `A  tt.example.com      -> <VM IP>`
   - `A  *.tt.example.com    -> <VM IP>`
2. Set the base domain and restart:

```bash
sudo nano /opt/team-talk/.env       # set BASE_DOMAIN=tt.example.com
sudo systemctl restart team-talk
```

Clans are now `<slug>.tt.example.com` and the admin panel is `admin.tt.example.com`.

### Configuration (`/opt/team-talk/.env`)

| Variable | Default | Meaning |
| :-- | :-- | :-- |
| `ANNOUNCED_IP` | auto-detected | Public IP advertised to voice clients. **Must be your public IP.** |
| `BASE_DOMAIN` | `<ip>.sslip.io` | Domain clans live under. |
| `MASTER_ADMIN_TOKEN` | random, printed at first start | Password for the master admin panel. **Set your own.** |
| `SERVER_LABEL` | `Ubuntu VM (<ip>)` | Name shown in the client. |
| `PORT` | `3080` | Local HTTP port (Caddy proxies to it). |
| `RTC_SINGLE_PORT` | `40000` | The one voice port. Match it in your firewall. |
| `DATA_DIR` | `/opt/team-talk/data` | SQLite database and uploaded files. **Back this up.** |

### Operating it

```bash
sudo systemctl status team-talk                  # is it running?
sudo journalctl -u team-talk -f                  # live logs
sudo journalctl -u team-talk | grep -i "master admin token"   # find the token if you didn't set one
sudo cp -r /opt/team-talk/data ~/tt-backup       # backup (database + files)
```

To update: `git pull`, then re-run `sudo bash deploy/deploy-ubuntu.sh`. Your `.env` and data are kept.

---

## 3. Option B: host on Cloudflare

> Experimental, see the note at the top. You need a free Cloudflare account and Node.js 22 or newer.

### 1. Create the Realtime SFU app (voice)

In the Cloudflare dashboard, open **Realtime** (formerly "Calls") → **SFU** → **Create application**. Copy the **App ID** and **App Secret**.

### 2. Configure and build

```bash
git clone https://github.com/AkashMaheema/teamtalk.git
cd teamtalk
corepack enable
pnpm install
pnpm build:shared && pnpm build:client
```

Edit `apps/server-cf/wrangler.jsonc` and fill in `CALLS_APP_ID`. Set `BASE_DOMAIN` too if you will use your own domain (see below).

### 3. Deploy

```bash
cd apps/server-cf
npx wrangler login
npx wrangler secret put CALLS_APP_SECRET     # paste the App Secret
npx wrangler secret put MASTER_ADMIN_TOKEN   # choose a strong password
npx wrangler deploy
```

Wrangler prints your URL, for example `https://team-talk.<your-account>.workers.dev`.

### 4. Reaching clans

- **Without a domain** (`workers.dev`): clans cannot have their own subdomain, so connect with `host/clan`, for example `team-talk.<account>.workers.dev/cod4`.
- **With your own domain** (needs the domain on Cloudflare):
  1. Add a **proxied** wildcard DNS record `*` (any placeholder IP, e.g. `192.0.2.1`, orange cloud on).
  2. Add a route to `apps/server-cf/wrangler.jsonc`:
     ```jsonc
     "routes": [{ "pattern": "*.example.com/*", "zone_name": "example.com" }]
     ```
  3. Set `BASE_DOMAIN` to `example.com` and run `npx wrangler deploy` again.
  4. Clans are now `cod4.example.com`, and the admin panel is `admin.example.com`.

  Use **one level** of subdomain (`cod4.example.com`, not `cod4.tt.example.com`): Cloudflare's free certificate covers only one wildcard level.

### 5. Get the starter clan's admin key

The `cod4` starter clan is created on the first request, but its admin key is not shown anywhere. Open the master panel at `https://<your-host>/?admin=1`, sign in with your `MASTER_ADMIN_TOKEN`, and press **New Admin Key** on the clan.

---

## 4. First steps after install

1. Open the **master panel**: `https://admin.<base-domain>` (or `https://<host>/?admin=1`). Sign in with the master token.
2. **Create a clan**: choose a display name and a subdomain slug, set slots to *Unlimited* (or a number), optionally a password. The panel shows the clan's **one-time admin privilege key**: copy it.
3. Open the clan's address in a browser or the app, enter a nickname, and connect.
4. In the client choose **Permissions → Use Privilege Key**, paste the key, and you become Clan Admin.
5. As admin you can create channels (right-click → *Create Channel*), drag channels to reorder or nest them, issue more keys for moderators, and ban or kick.
6. Share the clan address with your members. They need no account: each client generates its own cryptographic identity on first launch (export it under **Tools → Options** to keep your roles on another device).

Files: open a channel's **Files** button (or right-click → *Open File Browser*) to upload or download files under 10 MB.

---

## 5. Client apps

The same interface runs everywhere.

- **Browser / Android (instant):** open your clan address. In Chrome choose **Install app** / **Add to Home screen**. Use **Help → Get Apps** for the install button.
- **Native desktop and Android:** built with [Tauri v2](https://tauri.app). You need Node 22+, pnpm and [Rust](https://rustup.rs) (plus the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS; Android also needs Android Studio, the NDK and a JDK).

Tell the app which server to pre-fill by creating `apps/client/.env` (copy `.env.example`):

```bash
VITE_DEFAULT_SERVER=cod4.tt.example.com
```

Then build:

```bash
pnpm install
pnpm build:shared
cd apps/client

pnpm tauri:build                       # Windows (.msi/.exe), macOS (.dmg), Linux (.deb/.AppImage/.rpm)
pnpm tauri build --target universal-apple-darwin    # macOS universal (Intel + Apple Silicon)

pnpm tauri:android:init                # Android, first time only
pnpm tauri:android:build               # produces an .apk
```

Installers appear under `apps/client/src-tauri/target/release/bundle/` (or `$CARGO_TARGET_DIR`). On desktop, `Alt+V` is a global push-to-talk key and `Alt+M` toggles the microphone, even inside full-screen games.

**Auto-Updater & Update Checks:** Desktop builds include Tauri v2's signed auto-updater (`tauri-plugin-updater`), checking on startup and via **Help → Check for Updates**. To sign and publish auto-updates for your own fork:

1. Generate your own Ed25519 signing keypair: `pnpm --filter @team-talk/client exec tauri signer generate --ci -w ~/.tauri/team-talk.key`
2. Put the contents of `team-talk.key.pub` into `plugins.updater.pubkey` and set `plugins.updater.endpoints` (e.g. `https://<your-server>/downloads/latest.json` or GitHub Releases) in `apps/client/src-tauri/tauri.conf.json`.
3. Build with `TAURI_SIGNING_PRIVATE_KEY` set so `.sig` signatures are produced alongside `.msi`/`.exe`, and serve `latest.json`:

```json
{
  "version": "3.7.0",
  "notes": "What changed",
  "pub_date": "2026-12-15T00:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<contents of Team Talk_3.7.0_x64_en-US.msi.sig>",
      "url": "https://cod4.tt.example.com/downloads/Team-Talk-Windows.msi"
    }
  }
}
```

---

## 6. Moving clans between backends

In the master panel use **Export** to download a snapshot of every clan (channels, roles, privilege keys, bans), then **Import** on the other backend. This is how you move between a VM and Cloudflare, or between two VMs. Uploaded files and the live chat history are not part of the snapshot.

---

## 7. Local development

```bash
corepack enable
pnpm install              # if pnpm asks to approve build scripts: pnpm approve-builds --all
pnpm build                # shared + client + VM server
pnpm dev:vm               # server + web UI on http://localhost:3080
```

The master token and the starter clan's admin key are printed in the terminal on first run. Use `pnpm dev:client` for the Vite hot-reload UI on port 5173 (it proxies to `:3080`) and `pnpm dev:cf` for the Cloudflare worker.

Requires **Node.js 22.5 or newer** (the server uses the built-in `node:sqlite`).

---

## 8. Project layout

```
packages/shared      Protocol types, permissions, subdomain resolver
apps/server-vm       Node server: SQLite + mediasoup voice relay (Option A)
apps/server-cf       Cloudflare Worker + Durable Objects + Realtime SFU (Option B)
apps/client          React UI, PWA, and the Tauri app (src-tauri)
deploy/              Ubuntu installer, systemd unit, Caddyfile
```
