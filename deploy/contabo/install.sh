#!/usr/bin/env bash
# Instalimi i parë në Ubuntu 24.04 (Contabo). Përdorim:
#   POS_DOMAIN=pos.domeni.com APP_SECRET=... bash install.sh
set -euo pipefail
DIR=/opt/cafepos
[ "$(id -u)" = 0 ] || { echo "Ekzekutojeni si root"; exit 1; }
: "${POS_DOMAIN:?Jepni POS_DOMAIN}" "${APP_SECRET:?Jepni APP_SECRET (i njëjti si në Render)}"

echo "==> Përditësim i sistemit dhe Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get upgrade -y -qq
apt-get install -y -qq ca-certificates curl git ufw unattended-upgrades postgresql-client
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh

echo "==> Firewall: vetëm SSH, HTTP, HTTPS"
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null

echo "==> Kodi"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q; else git clone -q https://github.com/erikoleci/cafepos.git "$DIR"; fi
cd "$DIR/deploy/contabo"

if [ ! -f .env ]; then
  rnd() { openssl rand -hex 24; }
  cat > .env <<ENV
POS_DOMAIN=$POS_DOMAIN
DB_PASSWORD=$(rnd)
DB_ADMIN_PASSWORD=$(rnd)
ADMIN_PASSWORD=${ADMIN_PASSWORD:-$(rnd)}
APP_SECRET=$APP_SECRET
ENV
  chmod 600 .env
fi

echo "==> Ndezja"
docker compose up -d --build
install -m 755 backup.sh /usr/local/bin/cafepos-backup
echo "17 3 * * * root /usr/local/bin/cafepos-backup >> /var/log/cafepos-backup.log 2>&1" > /etc/cron.d/cafepos-backup
echo "Gati: https://$POS_DOMAIN (pasi domeni të tregojë IP-në e këtij serveri)"
