#!/usr/bin/env bash
# Merr versionin e fundit nga GitHub dhe e rindez (të dhënat mbeten).
set -euo pipefail
cd /opt/cafepos && git pull -q
cd deploy/contabo && /usr/local/bin/cafepos-backup && docker compose up -d --build app && docker image prune -f --filter label=com.docker.compose.project=cafepos >/dev/null
