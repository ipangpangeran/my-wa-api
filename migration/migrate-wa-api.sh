#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Migration & Bootstrap Script: WA API Inet (my-wa-api)
# Target OS : Ubuntu 26.04 LTS (compatible with Ubuntu 22.04 / 24.04)
# Method    : git clone (no source copy), PM2 service + Cloudflare Tunnel
#
# Usage:
#   sudo bash migrate-wa-api.sh
#
# Optional Environment Overrides:
#   REPO_URL         (default: git@github.com:ipangpangeran/my-wa-api.git)
#   BRANCH           (default: main)
#   APP_USER         (default: appuser)
#   APP_DIR          (default: /home/appuser/my-wa-api)
#   PM2_APP_NAME     (default: wa-api)
#   APP_PORT         (default: 3000)
#   CF_TUNNEL_ID     (default: 9197ee69-93ae-45f3-932f-fb7b1ba851f3)
#   CF_HOSTNAME      (default: api-wa.ipangpangeran.com)
#   CF_CRED_FILE     (default: /home/appuser/.cloudflared/9197ee69-93ae-45f3-932f-fb7b1ba851f3.json)
#   CF_TUNNEL_TOKEN  (optional: use if migrating to a dashboard-managed token tunnel)
# ==============================================================================

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: Please run this script with sudo or as root."
  exit 1
fi

REPO_URL="${REPO_URL:-git@github.com:ipangpangeran/my-wa-api.git}"
BRANCH="${BRANCH:-main}"
APP_USER="${APP_USER:-appuser}"
APP_HOME="$(eval echo "~${APP_USER}")"
APP_DIR="${APP_DIR:-${APP_HOME}/my-wa-api}"
PM2_APP_NAME="${PM2_APP_NAME:-wa-api}"
APP_PORT="${APP_PORT:-3000}"

CF_TUNNEL_ID="${CF_TUNNEL_ID:-9197ee69-93ae-45f3-932f-fb7b1ba851f3}"
CF_HOSTNAME="${CF_HOSTNAME:-api-wa.ipangpangeran.com}"
CF_CRED_FILE="${CF_CRED_FILE:-${APP_HOME}/.cloudflared/${CF_TUNNEL_ID}.json}"
CF_TUNNEL_TOKEN="${CF_TUNNEL_TOKEN:-}"
CF_SERVICE_NAME="${CF_SERVICE_NAME:-cloudflared-wa-api}"

EXPECTED_CHROME_VERSION="148.0.7778.97"
EXPECTED_CHROME_BIN="${APP_HOME}/.cache/puppeteer/chrome/linux-${EXPECTED_CHROME_VERSION}/chrome-linux64/chrome"

log() {
  echo -e "\n[$(date '+%Y-%m-%d %H:%M:%S')] [WA-API] $1"
}

run_as_app() {
  sudo -u "${APP_USER}" -H bash -lc "$1"
}

install_pkg_fallback() {
  local pkg_new="$1"
  local pkg_old="$2"
  if apt-cache show "${pkg_new}" >/dev/null 2>&1; then
    echo "${pkg_new}"
  elif apt-cache show "${pkg_old}" >/dev/null 2>&1; then
    echo "${pkg_old}"
  fi
}

# 1. System packages & Headless Chrome runtime dependencies
log "1/7 Installing system packages and Chrome/Puppeteer libraries..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y

BASE_PKGS=(
  git curl gnupg ca-certificates build-essential ffmpeg
  fonts-liberation fonts-noto-color-emoji
  libnss3 libnspr4 libgbm1 libdrm2 libxkbcommon0
  libxcomposite1 libxdamage1 libxfixes3 libxrandr2
  libpango-1.0-0 libcairo2 libxshmfence1 libexpat1
  xdg-utils wget
)

for pair in \
  "libasound2t64:libasound2" \
  "libatk1.0-0t64:libatk1.0-0" \
  "libatk-bridge2.0-0t64:libatk-bridge2.0-0" \
  "libcups2t64:libcups2" \
  "libgtk-3-0t64:libgtk-3-0" \
  "libglib2.0-0t64:libglib2.0-0" \
  "libdbus-1-3:libdbus-1-3"
do
  p="$(install_pkg_fallback "${pair%%:*}" "${pair##*:}")"
  [[ -n "${p}" ]] && BASE_PKGS+=("${p}")
done

apt-get install -y "${BASE_PKGS[@]}"

# Ensure app user exists
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  log "Creating user ${APP_USER}..."
  useradd -m -s /bin/bash "${APP_USER}"
fi

# 2. Install Node.js 20.x & PM2
log "2/7 Checking Node.js (>=20) and PM2..."
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
fi
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2
fi
log "Node $(node -v) | npm $(npm -v) | PM2 $(pm2 -v)"

# 3. Clone repository (no source copy)
log "3/7 Cloning repository ${REPO_URL} (branch: ${BRANCH}) -> ${APP_DIR}..."
mkdir -p "$(dirname "${APP_DIR}")"
chown "${APP_USER}:${APP_USER}" "$(dirname "${APP_DIR}")" || true

if [[ ! -d "${APP_DIR}/.git" ]]; then
  run_as_app "git clone --branch '${BRANCH}' '${REPO_URL}' '${APP_DIR}'"
else
  log "Repository already exists at ${APP_DIR}; fetching latest origin/${BRANCH}..."
  run_as_app "cd '${APP_DIR}' && git fetch origin '${BRANCH}' && git pull --ff-only origin '${BRANCH}'"
fi

# 4. Install npm dependencies & Puppeteer Chrome matching app.js executablePath
log "4/7 Installing npm dependencies..."
run_as_app "cd '${APP_DIR}' && npm install --no-audit --no-fund"

log "4b/7 Ensuring Puppeteer Chrome binary exists at ${EXPECTED_CHROME_BIN}..."
if [[ ! -x "${EXPECTED_CHROME_BIN}" ]]; then
  if ! run_as_app "cd '${APP_DIR}' && npx puppeteer browsers install 'chrome@${EXPECTED_CHROME_VERSION}'"; then
    log "Exact Chrome ${EXPECTED_CHROME_VERSION} unavailable; installing default Puppeteer Chrome and creating compatibility symlink..."
    run_as_app "cd '${APP_DIR}' && npx puppeteer browsers install chrome"
    INSTALLED_CHROME="$(run_as_app "cd '${APP_DIR}' && node -e \"console.log(require('puppeteer').executablePath())\"")"
    if [[ -n "${INSTALLED_CHROME}" && -x "${INSTALLED_CHROME}" ]]; then
      run_as_app "mkdir -p '$(dirname "${EXPECTED_CHROME_BIN}")' && ln -sf '${INSTALLED_CHROME}' '${EXPECTED_CHROME_BIN}'"
      log "Symlinked ${EXPECTED_CHROME_BIN} -> ${INSTALLED_CHROME}"
    else
      echo "WARNING: Could not resolve Puppeteer Chrome executable automatically."
    fi
  fi
fi

# 5. Check .env file (secrets are NOT stored in Git)
log "5/7 Checking environment file (.env)..."
if [[ ! -f "${APP_DIR}/.env" ]]; then
  cat <<'EOF' > "${APP_DIR}/.env"
# Copied template — please replace values with real production .env from old server!
WWEBJS_TEST_REMOTE_ID=
WWEBJS_TEST_CLIENT_ID=
WWEBJS_TEST_MD=
PORT=3000
API_KEY=CHANGE_ME
EOF
  chown "${APP_USER}:${APP_USER}" "${APP_DIR}/.env"
  chmod 600 "${APP_DIR}/.env"
  log "WARNING: Created placeholder ${APP_DIR}/.env. Copy real .env from old server and run: sudo -u ${APP_USER} pm2 restart ${PM2_APP_NAME} --update-env"
fi

# 6. Start PM2 service & enable boot startup
log "6/7 Starting PM2 service (${PM2_APP_NAME})..."
run_as_app "cd '${APP_DIR}' && if pm2 describe '${PM2_APP_NAME}' >/dev/null 2>&1; then pm2 restart '${PM2_APP_NAME}' --update-env; else pm2 start app.js --name '${PM2_APP_NAME}'; fi && pm2 save"
env PATH="$PATH:/usr/bin:/usr/local/bin" pm2 startup systemd -u "${APP_USER}" --hp "${APP_HOME}" >/dev/null 2>&1 || true
systemctl enable "pm2-${APP_USER}.service" >/dev/null 2>&1 || true

# 7. Setup Cloudflare Tunnel (cloudflared)
log "7/7 Setting up Cloudflare Tunnel..."
if ! command -v cloudflared >/dev/null 2>&1; then
  ARCH="$(dpkg --print-architecture)"
  curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${ARCH}.deb" -o /tmp/cloudflared.deb
  dpkg -i /tmp/cloudflared.deb
  rm -f /tmp/cloudflared.deb
fi

mkdir -p /etc/cloudflared

if [[ -n "${CF_TUNNEL_TOKEN}" ]]; then
  cat <<EOF > "/etc/systemd/system/${CF_SERVICE_NAME}.service"
[Unit]
Description=Cloudflare Tunnel - WA API (Token)
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
TimeoutStartSec=15
ExecStart=/usr/bin/cloudflared --no-autoupdate tunnel run --token ${CF_TUNNEL_TOKEN}
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now "${CF_SERVICE_NAME}.service"
  log "Cloudflare Tunnel (${CF_SERVICE_NAME}) started using CF_TUNNEL_TOKEN."
elif [[ -f "${CF_CRED_FILE}" ]]; then
  cat <<EOF > /etc/cloudflared/wa-api.yml
tunnel: ${CF_TUNNEL_ID}
credentials-file: ${CF_CRED_FILE}

ingress:
  - hostname: ${CF_HOSTNAME}
    service: http://localhost:${APP_PORT}
  - service: http_status:404
EOF
  cat <<EOF > "/etc/systemd/system/${CF_SERVICE_NAME}.service"
[Unit]
Description=Cloudflare Tunnel - WA API (${CF_TUNNEL_ID})
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
TimeoutStartSec=15
ExecStart=/usr/bin/cloudflared --no-autoupdate --config /etc/cloudflared/wa-api.yml tunnel run
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now "${CF_SERVICE_NAME}.service"
  log "Cloudflare Tunnel (${CF_SERVICE_NAME}) started using Tunnel ID ${CF_TUNNEL_ID}."
else
  log "NOTE: Cloudflare credentials file not found at ${CF_CRED_FILE} and CF_TUNNEL_TOKEN not set."
  echo "  Option A (Migrate existing Tunnel ID ${CF_TUNNEL_ID}):"
  echo "    1. Copy /home/appuser/.cloudflared/${CF_TUNNEL_ID}.json from old server to ${CF_CRED_FILE}"
  echo "    2. Re-run: sudo bash ${APP_DIR}/migration/migrate-wa-api.sh"
  echo "  Option B (Create new tunnel in Cloudflare Zero Trust Dashboard):"
  echo "    1. Create tunnel -> point Public Hostname (${CF_HOSTNAME} / wa-api.ipangpangeran.com) to http://localhost:${APP_PORT}"
  echo "    2. Re-run: sudo CF_TUNNEL_TOKEN='<TOKEN>' bash ${APP_DIR}/migration/migrate-wa-api.sh"
fi

# Health check
log "Running health check on port ${APP_PORT}..."
sleep 3
run_as_app "pm2 status '${PM2_APP_NAME}'"
if ss -tln | grep -q ":${APP_PORT} "; then
  log "SUCCESS: ${PM2_APP_NAME} is listening on port ${APP_PORT}."
else
  log "WARNING: Port ${APP_PORT} not listening yet. Check logs: sudo -u ${APP_USER} pm2 logs ${PM2_APP_NAME} --lines 50"
fi
log "REMINDER: .wwebjs_auth/ is excluded from Git. Scan QR via 'pm2 logs ${PM2_APP_NAME}' OR securely SCP .wwebjs_auth/ from old server."
