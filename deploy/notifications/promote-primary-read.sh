#!/usr/bin/env bash
# Stage 12.9.5B: upgrade only API, monitor and retention. Shared technical
# runtime link is deliberately NOT moved. No schema/role/credential writes.
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin GIT_OPTIONAL_LOCKS=0 SYSTEMD_PAGER=cat
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 2 && test "$1" = PROMOTE-PRIMARY-READ-ONLY
candidate="$2"
[[ "$candidate" =~ ^/opt/mkm-notification-stage\.[A-Za-z0-9]+$ ]]
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env && test -z "$(git status --porcelain)"
exec 9>/run/lock/mkm-notification-cutover.lock
flock -n 9
conf=/etc/mikrotik-manager/notifications
prod=/opt/mikrotik-manager/api
link=/opt/mkm-primary-runtime
old="$(readlink -e "$link")"
test -L "$link"
[[ "$old" =~ ^/opt/mkm-primary-[A-Za-z0-9._-]+$ ]] && test "$old" != "$link"
release=/opt/mkm-primary-api-notifications-8559ae7
test ! -e "$release" && test ! -L "$release"
for d in /opt "$candidate" "$candidate/plan" "$candidate/release" "$old" /etc/systemd/system /root/mkm-backups;do
 test -d "$d" && test ! -L "$d" && test "$(stat -c %u "$d")" = 0
 m="$(stat -c %a "$d")"; (( (8#$m & 022) == 0 ))
done
test "$(cat "$candidate/plan/revision.txt")" = 8559ae757e8697566c41c2ef0ffa8c59cf9c81e2
(cd "$candidate" && sha256sum --strict -c plan/SHA256SUMS >/dev/null)
diff -qr --no-dereference "$candidate/release" /opt/mkm-notification-runtime >/dev/null
# All runtime code must still match the reviewed stage, including scripts.
git diff --exit-code 8559ae757e8697566c41c2ef0ffa8c59cf9c81e2 HEAD -- src scripts package.json package-lock.json migrations
sql(){ runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"; }
scalar(){ sql -Atq -c "$1"; }
gates(){
 test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = mikrotik_manager:5432:mkm_primary_owner
 test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 60
 test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 060_notification_telegram_start.sql
 test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%' AND NOT rolcanlogin")" = 7
 test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 7
 test "$(scalar 'SELECT NOT capture_enabled FROM public.notification_runtime_control WHERE singleton')" = t
 test ! -e "$conf/runtime-reviewed" && test ! -L "$conf/runtime-reviewed"
 test ! -e /run/mkm-notification-enrollment
 for mode in publisher telegram telegram-poll email digest maintenance enrollment;do
  local flag=MKM_NOTIFICATION_ENABLED unit="mikrotik-notification-$mode.service"
  if [[ "$mode" = enrollment ]];then flag=MKM_NOTIFICATION_ENROLLMENT_ENABLED;unit=mikrotik-enrollment-broker.service;fi
  test "$(cat "$conf/$mode.env")" = "$flag=0"
  test "$(systemctl show "$unit" -p UnitFileState --value)" = disabled
  test "$(systemctl show "$unit" -p ActiveState --value)" = inactive
 done
}
gates
health(){ curl --noproxy '*' -fsS --max-time 3 http://127.0.0.1:3000/health 2>/dev/null | python3 -c 'import sys,json; d=json.load(sys.stdin);sys.exit(0 if d.get("status")=="online" and d.get("database")=="connected" else 1)' 2>/dev/null; }
status(){ curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' "$@" http://127.0.0.1:3000"$path"; }
health
test "$(path=/notifications/recipients status)" = 404
test "$(path=/equipments status)" = 401
units=(mikrotik-api.service mikrotik-monitor.service mikrotik-retention.service)
entries=(app monitor retention)
for i in 0 1 2;do
 u="${units[$i]}"; entry="${entries[$i]}"
 test "$(systemctl show "$u" -p WorkingDirectory --value)" = "$prod"
 test "$(systemctl show "$u" -p User --value)" = mikrotik-api
 # Do not replace arbitrary ExecStart options. Only exact known invocation.
 execstart="$(systemctl show "$u" -p ExecStart --value)"
 [[ "$execstart" == *"argv[]=/usr/bin/node $link/src/$entry.js ;"* ]]
 dir="/etc/systemd/system/$u.d"
 test -d "$dir" && test ! -L "$dir" && test "$(stat -c %u "$dir")" = 0
 m="$(stat -c %a "$dir")"; (( (8#$m & 022) == 0 ))
 test ! -e "$dir/99-stage12-read.conf" && test ! -L "$dir/99-stage12-read.conf"
 # Existing groups are snapshotted, never reset in the new drop-in.
done
for u in mikrotik-api.service mikrotik-monitor.service mikrotik-retention.timer mkm-primary-monitor-transport.service mkm-primary-hub.service mkm-lab-api.service mkm-lab-monitor.service;do systemctl is-active --quiet "$u";done
snapshot(){
 systemctl show mkm-primary-monitor-transport.service mkm-lab-api.service mkm-lab-monitor.service -p MainPID --value
 systemctl show mkm-primary-hub.service -p ActiveEnterTimestampMonotonic --value
 readlink -e "$link"
}
before="$(snapshot)"
groups="$(systemctl show mikrotik-api.service mikrotik-monitor.service mikrotik-retention.service -p SupplementaryGroups --value)"
test "$(df -Pk /opt | awk 'NR==2{print $4}')" -ge 5242880
backup="$(mktemp -d /root/mkm-backups/etapa12-primary-read.XXXXXX)"
chmod 700 "$backup"
echo "Registro protegido: $backup"
printf '%s\n' "$old" > "$backup/old-runtime.txt"
printf '%s\n' "$before" > "$backup/technical-baseline.txt"
for u in "${units[@]}";do systemctl cat "$u" > "$backup/$u.before";done
# Root-owned standalone release. Do not edit notification runtime or shared link.
install -d -m 0755 "$release"
cp -a "$candidate/release/." "$release/"
diff -qr --no-dereference "$candidate/release" "$release" >/dev/null
for entry in app monitor retention;do /usr/bin/node --check "$release/src/$entry.js";done
# Code/dependency validation under the actual API identity. No .env sourcing
# by root; parse it as data in a process running as mikrotik-api.
(cd "$prod" && runuser -u mikrotik-api -- env -i PATH=/usr/bin:/bin /usr/bin/node - "$release" <<'NODE'
try {
const assert=require('node:assert/strict'), fs=require('node:fs');
const root=process.argv[2], env=require(root+'/node_modules/dotenv').parse(fs.readFileSync('.env'));
assert.equal(env.DB_NAME,'mikrotik_manager');assert.equal(env.DB_PORT,'5432');
assert.equal(env.DB_USER,'mikrotik_manager');
assert.ok(['127.0.0.1','localhost','/run/postgresql','/var/run/postgresql'].includes(env.DB_HOST));
assert.equal(env.HOST,'127.0.0.1');assert.equal(env.PORT,'3000');
assert.ok(typeof env.JWT_SECRET==='string'&&env.JWT_SECRET.length>=64);
require(root+'/node_modules/pg');require(root+'/node_modules/argon2');
require(root+'/src/modules/notifications/notificationReadRoutes');
console.log('MKM_PRIMARY_READ_RUNTIME_IMPORT_OK');
} catch { console.error('MKM_PRIMARY_READ_RUNTIME_IMPORT_FAILED');process.exitCode=1; }
NODE
)
# Verify actual contracts using a restricted SQL role, without creating
# sessions or modifying data. Invalid session must yield no recipients.
sql < "$candidate/plan/clone-checks.sql" > "$backup/acl-read-check.log" 2>&1
echo MKM_PRIMARY_READ_PREFLIGHT_OK
phase=prepared
changed=()
ready(){
 for i in {1..30};do
  if health && systemctl is-active --quiet mikrotik-monitor.service;then return 0;fi
  sleep 1
 done
 return 1
}
recover(){
 local rc=$?
 trap - EXIT
 if ((rc));then
  echo "MKM_PRIMARY_READ_INTERRUPTED phase=$phase backup=$backup" >&2
  if [[ "$phase" != prepared ]];then
   set +e
   systemctl stop mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service
   for file in "${changed[@]}";do rm -f -- "$file";done
   systemctl daemon-reload
   systemctl start mikrotik-api.service mikrotik-monitor.service
   systemctl start mikrotik-retention.timer
   if ready && [[ "$(path=/notifications/recipients status)" = 404 ]] && [[ "$(snapshot)" = "$before" ]];then
    echo MKM_PRIMARY_READ_ORIGINAL_RUNTIME_RECOVERED >&2
   else echo MKM_PRIMARY_READ_RECOVERY_REQUIRES_REVIEW >&2;fi
  fi
 fi
 exit "$rc"
}
trap recover EXIT
trap 'printf "MKM_PRIMARY_READ_FAILED linha %s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
phase=stopping
systemctl stop mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service
for u in mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service;do
 test "$(systemctl show "$u" -p ActiveState --value)" = inactive
done
phase=dropins
for i in 0 1 2;do
 u="${units[$i]}"; entry="${entries[$i]}"
 file="/etc/systemd/system/$u.d/99-stage12-read.conf"
 # Register before writing so recovery removes partial files as well.
 changed+=("$file")
 { printf '%s\n' '[Service]' 'ExecStart=' "ExecStart=/usr/bin/node $release/src/$entry.js"
   if [[ "$entry" = app ]];then
    printf '%s\n' 'Environment=MKM_NOTIFICATION_API_ENABLED=1 MKM_NOTIFICATION_CONFIG_ENABLED=0 MKM_NOTIFICATION_ENROLLMENT_API_ENABLED=0'
   fi
 } > "$file"
 chmod 0644 "$file"
done
systemctl daemon-reload
for i in 0 1 2;do
 u="${units[$i]}"; entry="${entries[$i]}"
 [[ "$(systemctl show "$u" -p ExecStart --value)" == *"argv[]=/usr/bin/node $release/src/$entry.js ;"* ]]
done
test "$(systemctl show mikrotik-api.service mikrotik-monitor.service mikrotik-retention.service -p SupplementaryGroups --value)" = "$groups"
phase=starting
systemctl start mikrotik-api.service mikrotik-monitor.service
ready
# Confirm effective environment, not only drop-in declarations. Print
# no env/argv; values outside the three named flags never leave process.
pid="$(systemctl show mikrotik-api.service -p MainPID --value)"
python3 - "$pid" <<'PY'
import sys
env=dict(x.split(b'=',1) for x in open('/proc/'+sys.argv[1]+'/environ','rb').read().split(b'\0') if b'=' in x)
assert env.get(b'MKM_NOTIFICATION_API_ENABLED')==b'1'
assert env.get(b'MKM_NOTIFICATION_CONFIG_ENABLED')==b'0'
assert env.get(b'MKM_NOTIFICATION_ENROLLMENT_API_ENABLED')==b'0'
PY
for path in /notifications/recipients /notifications/recipients/1/preferences /notifications/recipients/1/equipments /notifications/recipients/1/history /notifications/recipients/1/digests /equipments;do
 test "$(status)" = 401
done
# Unauthenticated requests to write routes must be absent (404), not
# merely reject auth. Empty dummy bodies, no real recipient or destination.
test "$(path=/notifications/enrollment status -X POST)" = 404
test "$(path=/notifications/recipients/1/state status -X PATCH)" = 404
test "$(path=/notifications/recipients/1 status -X DELETE)" = 404
test "$(path=/notifications/recipients/1/preferences status -X PUT)" = 404
test "$(path=/notifications/recipients/1/equipments/1 status -X PUT)" = 404
test "$(path=/notifications/recipients/1/equipments/1 status -X DELETE)" = 404
test "$(path=/notifications/recipients/1/renew status -X POST)" = 404
test "$(path=/notifications/recipients/1/confirm-email status -X POST)" = 404
echo MKM_PRIMARY_READ_HTTP_GATES_OK
systemctl start mikrotik-retention.timer
systemctl is-active --quiet mikrotik-retention.timer
gates
test "$(snapshot)" = "$before"
health
echo MKM_PRIMARY_READ_TECHNICAL_RUNTIME_UNCHANGED_OK
phase=finished
echo MKM_STAGE12_9_5B_PRIMARY_READ_OK
echo "Registro protegido: $backup"
