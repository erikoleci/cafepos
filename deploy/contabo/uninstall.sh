#!/usr/bin/env bash
# Heq VETËM POS-in (projekti Docker 'cafepos' dhe skedarët e tij). Nuk prek aplikacione të tjera.
set -u
pkill -f cafepos-install.sh 2>/dev/null && echo "U ndal instalimi që po punonte." ; sleep 2
if [ -f /opt/cafepos/deploy/contabo/docker-compose.yml ]; then
  (cd /opt/cafepos/deploy/contabo && POS_DOMAIN=x DB_PASSWORD=x DB_ADMIN_PASSWORD=x ADMIN_PASSWORD=x APP_SECRET=x docker compose -p cafepos down -v --rmi local --remove-orphans 2>&1 | tail -3)
fi
docker ps -a --filter label=com.docker.compose.project=cafepos -q | xargs -r docker rm -f
docker volume ls -q --filter label=com.docker.compose.project=cafepos | xargs -r docker volume rm
# imazhi postgres:17 u shkarkua për POS-in; hiqet vetëm nëse s'e përdor asnjë kontejner tjetër
if [ -z "$(docker ps -a --filter ancestor=postgres:17 -q)" ]; then docker image rm postgres:17 >/dev/null 2>&1 && echo "U hoq imazhi postgres:17."; fi
RELOAD=0
for f in /etc/nginx/sites-enabled/cafepos /etc/nginx/sites-available/cafepos; do [ -e "$f" ] && { rm -f "$f"; RELOAD=1; echo "U hoq $f"; }; done
[ $RELOAD = 1 ] && nginx -t 2>/dev/null && systemctl reload nginx
rm -f /etc/cron.d/cafepos-backup /usr/local/bin/cafepos-backup /root/cafepos-install.sh
rm -rf /opt/cafepos
echo "== Pas pastrimit"
docker ps --format '{{.Names}} | {{.Status}}'
ls /opt; ls /etc/nginx/sites-enabled
curl -s -o /dev/null -w "365sim (127.0.0.1:3001): HTTP %{http_code}\n" http://127.0.0.1:3001/ || true
