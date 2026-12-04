#!/usr/bin/env bash
# Instalimi i POS-it. Në server bosh instalon Docker, nginx, certbot dhe firewall-in.
# Nëse gjen aplikacione të tjera ndalon (FORCE_SHARED=1 për ta lejuar); faqet e tjera të nginx nuk preken kurrë.
#   POS_DOMAIN=pos.domeni.com APP_SECRET=... bash install.sh
set -euo pipefail
DIR=/opt/cafepos
[ "$(id -u)" = 0 ] || { echo "Ekzekutojeni si root"; exit 1; }
: "${POS_DOMAIN:?Jepni POS_DOMAIN}" "${APP_SECRET:?Jepni APP_SECRET}"
# Mbrojtje: nëse serveri ka aplikacione të tjera, ndalo (që të mos instalohet gabimisht në serverin e duhur për diçka tjetër).
OTHERS=$( (docker ps -a --format '{{.Names}}' 2>/dev/null | grep -v '^cafepos-' ; ls /etc/nginx/sites-enabled 2>/dev/null | grep -vE '^(default|cafepos)$') || true)
if [ -n "$OTHERS" ] && [ "${FORCE_SHARED:-0}" != 1 ]; then
  echo "NDALOVA: ky server ka aplikacione të tjera:"; echo "$OTHERS"; echo "Asgjë nuk u ndryshua."; exit 3
fi

echo "==> 0/5 Paketat (vetëm nëse mungojnë)"
export DEBIAN_FRONTEND=noninteractive
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
need=""; for p in git nginx certbot; do command -v $p >/dev/null || need="$need $p"; done
[ -n "$need" ] && { apt-get update -qq; apt-get install -y -qq git nginx certbot python3-certbot-nginx unattended-upgrades; }
if command -v ufw >/dev/null && ! ufw status | grep -q "Status: active"; then
  ufw allow OpenSSH >/dev/null; ufw allow 'Nginx Full' >/dev/null; ufw --force enable >/dev/null; echo "Firewall: vetëm SSH, HTTP, HTTPS."
fi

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
