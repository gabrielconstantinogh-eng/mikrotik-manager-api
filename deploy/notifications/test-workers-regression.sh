#!/usr/bin/env bash
# Consolidated disposable regression. No production service installation.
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
declare -a results=()
failed=0
echo "===== REVISAO ====="
git log -1 --oneline
run(){
 local name="$1" rc=0; shift
 echo "===== $name ====="
 "$@" >"$logs/$name.log" 2>&1 || rc=$?
 if ((rc==0)); then results+=("$name PASS");tail -8 "$logs/$name.log"
 else results+=("$name FAIL ($rc)");failed=1;tail -35 "$logs/$name.log";fi
}
# The two DB modes use independent containers and clean fixtures.
run NOTIFICATIONS node --test tests/notifications/*.test.js
run API npm test
run POSTGRES env MKM_NOTIFICATION_PROCESS_LAB=0 bash deploy/stable/test-primary-database-security.sh
if [[ "${MKM_NOTIFICATION_PROCESS_LAB:-0}" = 1 ]]; then
 run PROCESS_LAB env MKM_NOTIFICATION_PROCESS_LAB=1 bash deploy/stable/test-primary-database-security.sh
fi
if [[ "${MKM_NOTIFICATION_RELAY_SHUTDOWN_LAB:-0}" = 1 ]]; then
 run RELAY_SHUTDOWN env MKM_NOTIFICATION_PROCESS_LAB=1 MKM_NOTIFICATION_ENROLLMENT_LAB=1 MKM_NOTIFICATION_INTERACTIVE_LAB=0 MKM_NOTIFICATION_LIVE_LAB=0 MKM_NOTIFICATION_RELAY_SHUTDOWN_LAB=1 bash deploy/stable/test-primary-database-security.sh
fi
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
test -z "$(git status --porcelain)" || { results+=("CHECKOUT FAIL");failed=1; }
echo '===== RESUMO CONSOLIDADO ====='
printf '%s\n' "${results[@]}"
if ((failed)); then echo MKM_STAGE12_6_REGRESSION_FAILED;exit 1;fi
echo MKM_STAGE12_6_REGRESSION_OK
