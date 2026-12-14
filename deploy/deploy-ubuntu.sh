#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Team Talk (TT) — 1-Command Portable Ubuntu Installer (Azure / AWS / Any VPS)
# ==============================================================================

PUBLIC_IP="${ANNOUNCED_IP:-$(curl -4 -fsSL https://ifconfig.me || curl -4 -fsSL https://api.ipify.org)}"
DASHED_IP="${PUBLIC_IP//./-}"
DEFAULT_BASE_DOMAIN="${DASHED_IP}.sslip.io"
BASE_DOMAIN="${BASE_DOMAIN:-$DEFAULT_BASE_DOMAIN}"
SERVER_LABEL="${SERVER_LABEL:-Ubuntu VM (${PUBLIC_IP})}"

echo "============================================================="
echo " Installing Team Talk (TT) Voice Server"
echo " Public IP:   ${PUBLIC_IP}"
echo " Base Domain: ${BASE_DOMAIN}"
echo "============================================================="

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg build-essential python3 python3-pip debian-keyring debian-archive-keyring apt-transport-https

# 1. Install Node.js 24 LTS if missing or older than v22.5
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
  if [ "$NODE_MAJOR" -ge 24 ]; then
    NEED_NODE=0
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

corepack enable || npm install -g pnpm

# 2. Install Caddy for free automatic per-clan subdomain HTTPS
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

# 3. Build Team Talk in /opt/team-talk
mkdir -p /opt/team-talk
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "$SRC_DIR" != "/opt/team-talk" ]; then
  cp -a "$SRC_DIR/." /opt/team-talk/
fi

cd /opt/team-talk
if [ -f "apps/client/dist/index.html" ] && [ -f "apps/server-vm/dist/index.js" ]; then
  pnpm install --prod --filter @team-talk/server-vm...
else
  pnpm install
  pnpm approve-builds --all || true
  pnpm build
fi

# 4. Write environment file if not already customized
if [ ! -f /opt/team-talk/.env ]; then
  cat >/opt/team-talk/.env <<EOF
PORT=3080
ANNOUNCED_IP=${PUBLIC_IP}
BASE_DOMAIN=${BASE_DOMAIN}
SERVER_LABEL=${SERVER_LABEL}
RTC_MIN_PORT=40000
RTC_MAX_PORT=40500
DATA_DIR=/opt/team-talk/data
EOF
fi

# 5. Configure systemd & Caddy
cp /opt/team-talk/deploy/team-talk.service /etc/systemd/system/team-talk.service
cp /opt/team-talk/deploy/Caddyfile /etc/caddy/Caddyfile

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw allow 3080/tcp
  ufw allow 40000:40500/udp
  ufw allow 40000:40500/tcp
fi

systemctl daemon-reload
systemctl enable --now team-talk
systemctl restart team-talk
systemctl enable --now caddy
systemctl reload caddy || systemctl restart caddy

sleep 2
echo "============================================================="
echo " Team Talk (TT) is LIVE!"
echo " Starter Clan URL:   https://cod4.${BASE_DOMAIN}"
echo " Master Admin Panel: https://admin.${BASE_DOMAIN}"
echo " (Remember to ensure Cloud Firewall / NSG allows TCP 80,443 and UDP 40000-40500)"
echo "============================================================="
journalctl -u team-talk -n 25 --no-pager
