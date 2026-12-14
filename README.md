# Team Talk (TT)

Zero-cost, self-hosted voice communication platform modeled directly after **TeamSpeak 3**, built with **unlimited clients per clan**, **separate Clan Virtual Servers with dedicated subdomains**, and **dual-engine hosting** so you can run on **any Linux VM (Azure / AWS / Oracle)** and **Cloudflare Serverless** side-by-side.

---

## Key Capabilities

- **Unlimited Clients & Zero Licensing Fees**: Set any clan to **Unlimited (`0`)** or any custom slot cap.
- **Separate Clans with Dedicated Subdomains**:
  - `cod4.tt.yourdomain.com` (or `cod4.<dashed-ip>.sslip.io` with zero DNS setup!) → Clan 1
  - `apex.tt.yourdomain.com` → Clan 2
  - `admin.tt.yourdomain.com` → **Master Clan Control Panel**
- **Dual Hosting Engines + Live Benchmark**:
  - **Target A (`apps/server-vm`)**: Node.js 24 + `node:sqlite` + `mediasoup` C++ Opus UDP SFU + Caddy automatic SSL.
  - **Target B (`apps/server-cf`)**: 100% Serverless Cloudflare Workers + SQLite Durable Objects + Cloudflare Realtime SFU (1,000 GB/month free egress across 310+ global cities).
  - **Built-in Benchmark (`Connection Info`)**: Compare real WebRTC RTT ping, jitter, packet loss, and Opus bitrate between Azure/AWS and Cloudflare Edge live inside the app.
- **TeamSpeak Parity**:
  - Compact channel tree, spacers, passwords, moderated channels (Talk Power), temporary channels, drag-and-drop user moving, Poke popup + alarm, Whisper hotkeys, 0%–200% per-user local volume boost, cryptographic identities, and TS3-style one-time **Privilege Keys**.
  - **Tauri v2 Desktop App (`apps/client/src-tauri`)** for lightweight (~10 MB) Windows usage with global OS Push-to-Talk (`Alt+V`) and Mic Mute (`Alt+M`) while in fullscreen games.

---

## 1. Local Development

```bash
pnpm install
pnpm build
pnpm dev:vm
```
- Server + Web UI runs on `http://localhost:3080` (or `pnpm dev:client` for Vite HMR on `http://localhost:5173`).
- Master Admin Token and initial `cod4` Clan Admin Privilege Key are printed in the terminal on first startup.

---

## 2. Deploy on Azure / AWS / Any Ubuntu VM

Copy `team-talk/` to your Ubuntu server and run:

```bash
sudo bash deploy/deploy-ubuntu.sh
```

To use your own custom domain later, set `BASE_DOMAIN=tt.yourdomain.com` in `/opt/team-talk/.env`, point `tt.yourdomain.com` and `*.tt.yourdomain.com` (`A` records) to your VM's public IP, and run `sudo systemctl restart team-talk`.

**Required Cloud Firewall / AWS Security Group / Azure NSG Inbound Ports:**
- `TCP 80` & `TCP 443` (HTTPS, WebSockets, automatic Let's Encrypt TLS)
- `UDP 40000` & `TCP 40000` (Single-port multiplexed `WebRtcServer` — handles all voice streams across all clans over one port!)

---

## 3. Deploy 100% Serverless on Cloudflare Free Tier

1. Create a free Cloudflare Realtime SFU App at `https://dash.cloudflare.com/?to=/:account/calls` and copy your `CALLS_APP_ID` and `CALLS_APP_SECRET`.
2. Put `CALLS_APP_ID` (and optional `BASE_DOMAIN`) in `apps/server-cf/wrangler.jsonc`.
3. Set secrets and deploy:

```bash
pnpm build:shared
pnpm build:client
cd apps/server-cf
npx wrangler secret put CALLS_APP_SECRET
npx wrangler secret put MASTER_ADMIN_TOKEN
npx wrangler deploy
```

4. **Migrate Clans Between Azure & Cloudflare**: Open `Master Clans` on Azure → click **Export** → open `Master Clans` on Cloudflare → click **Import**!

---

## 4. Build Cross-Platform Client Apps (Windows, macOS, Linux & Android)

Team Talk 3 Client (`apps/client/src-tauri`) uses **Tauri v2** + **PWA** so the exact same TS3 interface runs on all four platforms:

- **Windows (`.exe` NSIS / `.msi`)**:
  ```bash
  pnpm --filter @team-talk/client tauri:build
  ```
- **macOS (`.dmg` Universal Apple Silicon + Intel)**:
  ```bash
  pnpm --filter @team-talk/client tauri build --target universal-apple-darwin
  ```
- **Linux (`.AppImage` / `.deb` / `.rpm`)**:
  ```bash
  pnpm --filter @team-talk/client tauri:build
  ```
- **Android (`.apk` Native Tauri Mobile + Instant Chrome PWA Install)**:
  ```bash
  pnpm --filter @team-talk/client tauri:android:init
  pnpm --filter @team-talk/client tauri:android:build
  ```
  *(Or open `https://cod4.<your-domain>` in Chrome on Android and tap **Help → Get Apps → Install App Now** for instant home-screen installation with touch Push-To-Talk and Screen WakeLock.)*

- **Automated 4-OS Cloud Builds**: Push to GitHub and trigger [`.github/workflows/build-clients.yml`](.github/workflows/build-clients.yml) (`workflow_dispatch` or `v*` tag) to compile **Windows, macOS, Linux, and Android** installers automatically on GitHub Actions.
