#!/usr/bin/env bash
# Përditësim automatik i POS-it nga GitHub. Prek VETËM cafepos.
# Që të mos ndërpritet shitja, zbatohet vetëm natën (ora 03–06, ora e serverit),
# përveç kur nisni me dorë: FORCE=1 bash auto-update.sh
set -euo pipefail
exec 9>/var/lock/cafepos-auto-update.lock
flock -n 9 || exit 0
H=$(date +%-H)
if [ "${FORCE:-0}" != 1 ] && { [ "$H" -lt 3 ] || [ "$H" -ge 6 ]; }; then exit 0; fi
cd /opt/cafepos
git fetch -q origin main
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "$(date '+%F %T') kod i ri: $(git rev-parse --short origin/main)"
  bash /opt/cafepos/deploy/contabo/update.sh
  echo "$(date '+%F %T') u përditësua"
fi
