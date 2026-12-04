#!/usr/bin/env bash
# Kopja e natës: databaza e POS-it, mbahen 14 ditët e fundit.
set -euo pipefail
cd /opt/cafepos/deploy/contabo
mkdir -p /opt/backups
F=/opt/backups/pos-$(date +%Y%m%d-%H%M).sql.gz
docker compose exec -T db pg_dump -U postgres pos | gzip > "$F"
[ "$(stat -c %s "$F")" -gt 1000 ] || { echo "$(date) Kopja doli shumë e vogël: $F"; exit 1; }
find /opt/backups -name 'pos-*.sql.gz' -mtime +14 -delete
echo "$(date) OK $F"
