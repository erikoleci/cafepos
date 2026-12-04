#!/usr/bin/env bash
# Vetëm lexim: tregon çfarë punon në server para se të instalohet diçka.
echo "== OS"; . /etc/os-release; echo "$PRETTY_NAME"; uptime
echo "== Porta të hapura"; ss -tlnp | tail -n +2 | awk '{print $4, $6}'
echo "== Docker"; docker ps -a --format '{{.Names}} | {{.Image}} | {{.Status}} | {{.Ports}}' 2>/dev/null || echo "pa docker"
echo "== Shërbime që punojnë"
systemctl list-units --type=service --state=running --no-legend | awk '{print $1}' \
  | grep -vE '^(systemd|dbus|cron|ssh|rsyslog|polkit|getty|serial-getty|unattended|multipath|udisks|ModemManager|networkd|qemu|snapd|user@|packagekit|fwupd|irqbalance|chrony|atd)'
echo "== Dosje"; ls -la /opt /srv /var/www /home 2>/dev/null | grep -v '^total'
du -xsh /root /home /opt /srv /var/lib/docker /var/www /var/lib/postgresql /var/lib/mysql 2>/dev/null
echo "== Procese më të mëdha (RAM)"; ps -eo rss,comm --sort=-rss | head -8
echo "== Firewall"; ufw status 2>/dev/null | head -5
echo "== Cron"; crontab -l 2>/dev/null | grep -v '^#'; ls /etc/cron.d 2>/dev/null
echo "== Nginx: faqet aktive"
for f in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do [ -e "$f" ] || continue; echo "--- $f"; grep -E '^\s*(listen|server_name|proxy_pass|root|ssl_certificate )' "$f" | sed 's/^\s*//'; done
echo "== Certifikata"; ls /etc/letsencrypt/live 2>/dev/null
echo "== Cloudflare tunnel"; docker inspect sim365-tunnel-1 --format '{{range .Config.Cmd}}{{.}} {{end}}' 2>/dev/null | sed -E 's/(--token|token) [^ ]+/\1 ***/'
