#!/usr/bin/env bash
# Instalimi i POS-it në një server që ka TASHMË aplikacione të tjera (365sim).
# Nuk bën përditësim sistemi, nuk prek firewall-in, Docker-in ose faqet e tjera të nginx.
#   POS_DOMAIN=pos.domeni.com APP_SECRET=... bash install.sh
set -euo pipefail
DIR=/opt/cafepos
[ "$(id -u)" = 0 ] || { echo "Ekzekutojeni si root"; exit 1; }
: "${POS_DOMAIN:?Jepni POS_DOMAIN}" "${APP_SECRET:?Jepni APP_SECRET}"
command -v docker >/dev/null || { echo "Docker mungon: ndalova (s'e instaloj vetë në këtë server)."; exit 1; }
command -v nginx >/dev/null || { echo "Nginx mungon: ndalova."; exit 1; }
command -v git >/dev/null || apt-get install -y -qq git

echo "==> 1/5 Kodi"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q; else git clone -q https://github.com/erikoleci/cafepos.git "$DIR"; fi
cd "$DIR/deploy/contabo"

echo "==> 2/5 Fjalëkalimet (krijohen një herë, ruhen vetëm në server)"
if [ ! -f .env ]; then
  rnd() { openssl rand -hex 24; }
  umask 077
  printf 'POS_DOMAIN=%s\nDB_PASSWORD=%s\nDB_ADMIN_PASSWORD=%s\nADMIN_PASSWORD=%s\nAPP_SECRET=%s\n' \
    "$POS_DOMAIN" "$(rnd)" "$(rnd)" "$(rnd)" "$APP_SECRET" > .env
fi
sed -i "s|^POS_DOMAIN=.*|POS_DOMAIN=$POS_DOMAIN|" .env

echo "==> 3/5 Databaza dhe POS-i (Docker, projekt i veçantë 'cafepos')"
docker compose up -d --build
for i in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:3002/api/health && break; sleep 2; done
curl -fsS http://127.0.0.1:3002/api/health >/dev/null && echo "POS-i u ndez." || { echo "POS-i nuk u ndez"; docker compose logs --tail 30 app; exit 1; }

echo "==> 4/5 Nginx: vetëm një skedar i ri për $POS_DOMAIN"
SITE=/etc/nginx/sites-available/cafepos
sed "s|__POS_DOMAIN__|$POS_DOMAIN|" nginx-cafepos.conf > /tmp/cafepos.nginx
if [ -f "$SITE" ] && grep -q "listen 443" "$SITE"; then
  echo "Konfigurimi me HTTPS ekziston, nuk e mbishkruaj."
else
  cp /tmp/cafepos.nginx "$SITE"; ln -sf "$SITE" /etc/nginx/sites-enabled/cafepos
fi
if nginx -t 2>/dev/null; then systemctl reload nginx; echo "Nginx u rifreskua (pa ndërprerje)."; else
  echo "Konfigurimi i nginx ka gabim: e heq dhe s'prek asgjë."; rm -f /etc/nginx/sites-enabled/cafepos; nginx -t; exit 1; fi

echo "==> 5/5 HTTPS (certbot, vetëm për $POS_DOMAIN) dhe kopja e natës"
certbot --nginx -d "$POS_DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring --redirect -q \
  || echo "KUJDES: certifikata HTTPS nuk u mor (kontrolloni që domeni tregon këtë server). POS-i punon me http:// derisa të rregullohet."
nginx -t 2>/dev/null && systemctl reload nginx
install -m 755 backup.sh /usr/local/bin/cafepos-backup
echo "17 3 * * * root /usr/local/bin/cafepos-backup >> /var/log/cafepos-backup.log 2>&1" > /etc/cron.d/cafepos-backup
echo "Gati: https://$POS_DOMAIN"
