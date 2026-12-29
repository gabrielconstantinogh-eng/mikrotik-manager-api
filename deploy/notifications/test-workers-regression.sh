#!/usr/bin/env bash
# Read-only checkout checks, no live provider calls, no systemd installation.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env
test -z "$(git status --porcelain)"
test -d node_modules
docker image inspect postgres:16 >/dev/null
exec 9>/run/lock/mkm-notification-regression.lock
flock -n 9
logs="$(mktemp -d /tmp/mkm-notification-regression.XXXXXX)"
trap 'echo "Logs: $logs"' EXIT
echo "===== REVISAO ====="
git log -1 --oneline
run(){ local name="$1"; shift; echo "===== $name ====="; if "$@" >"$logs/$name.log" 2>&1; then tail -12 "$logs/$name.log"; else tail -100 "$logs/$name.log"; return 1; fi; }
run NOTIFICATIONS node --test tests/notifications/*.test.js
run API npm test
run POSTGRES bash deploy/stable/test-primary-database-security.sh
echo '===== SYSTEMD STATIC ====='
# Verify unit syntax without installing users, files or starting anything.
# Missing planned paths are expected, so use a temporary copy with only
# executable and working directory substituted. Never touch /etc/systemd.
mkdir "$logs/units"
for unit in deploy/notifications/*.service; do
 sed -e 's|^WorkingDirectory=.*|WorkingDirectory=/tmp|' \
     -e 's|^ExecStart=.*|ExecStart=/usr/bin/true|' \
     -e '/^LoadCredential=/d' "$unit" >"$logs/units/${unit##*/}"
done
run SYSTEMD systemd-analyze verify "$logs"/units/*.service
if [[ "${MKM_NOTIFICATION_SYSTEMD_PROBE:-0}" = 1 ]]; then
 run SYSTEMD_RUNTIME bash deploy/notifications/test-systemd-runtime.sh
fi
test -z "$(git status --porcelain)"
echo MKM_STAGE12_6_REGRESSION_OK
