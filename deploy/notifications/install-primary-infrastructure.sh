#!/usr/bin/env bash
# Explicit two-mode installer. CHECK is read-only. APPLY changes primary.
# Never activate notification workers or replace the primary runtime.
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin GIT_OPTIONAL_LOCKS=0 SYSTEMD_PAGER=cat
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 3
action="$1"; candidate="$2"; rehearsal="$3"
[[ "$action" = CHECK || "$action" = APPLY-PRIMARY-038-060-DISABLED ]]
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env && test -z "$(git status --porcelain)"
exec 9>/run/lock/mkm-notification-cutover.lock
flock -n 9
[[ "$candidate" =~ ^/opt/mkm-notification-stage\.[A-Za-z0-9]+$ ]]
[[ "$rehearsal" =~ ^/root/mkm-backups/etapa12-atomic\.[A-Za-z0-9]+$ ]]
for d in /opt /root/mkm-backups "$candidate" "$candidate/release" "$candidate/plan" "$rehearsal";do
 test -d "$d" && test ! -L "$d" && test "$(stat -c %u "$d")" = 0
 m="$(stat -c %a "$d")"; (( (8#$m & 022) == 0 ))
done
plan="$candidate/plan"
conf=/etc/mikrotik-manager/notifications
runtime=/opt/mkm-notification-runtime
test "$(cat "$plan/revision.txt")" = 8559ae757e8697566c41c2ef0ffa8c59cf9c81e2
(cd "$candidate" && sha256sum --strict -c plan/SHA256SUMS >/dev/null)
(cd "$rehearsal" && sha256sum --strict -c RECOVERY-SHA256SUMS >/dev/null && sha256sum --strict -c recovery.tar.gpg.sha256 >/dev/null)
python3 deploy/notifications/build-atomic-cutover.py "$plan" | cmp -s - "$rehearsal/atomic-cutover.sql"
grep -Fq 'ERROR:  MKM_INTENTIONAL_ROLLBACK' "$rehearsal/atomic-rollback.log"
test -f "$rehearsal/data-after.sha256"
cmp -s "$rehearsal/data-before.sha256" "$rehearsal/data-after.sha256"
cmp -s "$rehearsal/sequences-before.txt" "$rehearsal/sequences-after.txt"
for p in "$runtime" /opt/mikrotik-manager/notification-runtime "$conf/runtime-reviewed" /run/mkm-notification-enrollment;do
 test ! -e "$p" && test ! -L "$p"
done
test "$(stat -c '%u:%g:%a' "$conf")" = 0:0:700
test ! -L "$conf"
roles=(mkm_notify_publish mkm_notify_telegram mkm_notify_poll mkm_notify_email mkm_notify_digest mkm_notify_maintenance mkm_notify_enroll)
modes=(publisher telegram telegram-poll email digest maintenance enrollment)
units=()
for mode in "${modes[@]}";do
 flag=MKM_NOTIFICATION_ENABLED
 unit="mikrotik-notification-$mode.service"
 if [[ "$mode" = enrollment ]];then flag=MKM_NOTIFICATION_ENROLLMENT_ENABLED;unit=mikrotik-enrollment-broker.service;fi
 units+=("$unit")
 test -f "$conf/$mode.env" && test ! -L "$conf/$mode.env"
 test "$(stat -c '%u:%g:%a' "$conf/$mode.env")" = 0:0:600
 test "$(cat "$conf/$mode.env")" = "$flag=0"
 test "$(systemctl show "$unit" -p LoadState --value)" = not-found
 test ! -e "/etc/systemd/system/$unit" && test ! -L "/etc/systemd/system/$unit"
done
for name in vault-encryption vault-lookup telegram-token telegram-bot-id brevo-key brevo-sender;do
 test -f "$conf/$name" && test ! -L "$conf/$name"
 test "$(stat -c '%u:%g:%a' "$conf/$name")" = 0:0:600
 # Match the exact credential bytes protected by the external backup.
 tar -xOf "$rehearsal/runtime-config.tar" "etc/mikrotik-manager/notifications/$name" | cmp -s - "$conf/$name"
done
for role in "${roles[@]}";do
 test "$(id -u "$role")" != 0
 test "$(id -Gn "$role")" = "$role"
done
for name in pg_hba.conf pg_ident.conf;do
 test -f "/etc/postgresql/16/main/$name" && test ! -L "/etc/postgresql/16/main/$name"
 cmp -s "$plan/$name.before" "/etc/postgresql/16/main/$name"
 test "$(stat -c '%u:%g:%a' "/etc/postgresql/16/main/$name")" = "$(cat "$plan/$name.metadata")"
done
sql(){ runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c statement_timeout=60000 -c lock_timeout=5000' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"; }
scalar(){ sql -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = mikrotik_manager:5432:mkm_primary_owner
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 38
test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 038_activation_lock_privileges.sql
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
test "$(scalar 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')" = 0
test "$(scalar 'SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL')" = 0
health(){ test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)" = 200; }
for u in mikrotik-api.service mikrotik-monitor.service mikrotik-retention.timer;do systemctl is-active --quiet "$u";done
health
transport=mkm-primary-monitor-transport.service
test "$(systemctl show "$transport" -p User --value)" = mkm_primary_monitor_transport
systemctl is-active --quiet "$transport"
systemctl is-active --quiet mkm-primary-hub.service
hub_before="$(systemctl show mkm-primary-hub.service -p ActiveEnterTimestampMonotonic --value)"
lab_before="$(systemctl show mkm-lab-api.service mkm-lab-monitor.service -p MainPID --value)"
oldruntime="$(readlink -e /opt/mkm-primary-runtime)"
test -L /opt/mkm-primary-runtime
[[ "$oldruntime" =~ ^/opt/mkm-primary-[A-Za-z0-9._-]+$ ]]
test "$(df -Pk /root/mkm-backups | awk 'NR==2{print $4}')" -ge 5242880
# Report connection counts/roles only; never queries, addresses or secrets.
sql -c "SELECT usename,backend_type,state,count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() GROUP BY 1,2,3 ORDER BY 1,2,3"
echo MKM_PRIMARY_INSTALL_PREFLIGHT_OK
if [[ "$action" = CHECK ]];then
 echo MKM_PRIMARY_INSTALL_CHECK_ONLY_OK
 exit 0
fi
# Operator explicitly authorized downtime. Stop only the known writers.
# Other connected primary clients are a blocker, not targets to kill.
backup="$(mktemp -d /root/mkm-backups/etapa12-production-cutover.XXXXXX)"
chmod 700 "$backup"
phase=before-stop
hba_changed=0
installed=()
runtime_created=0
finish(){
 local rc=$?
 trap - EXIT
 if ((rc));then
  echo "MKM_PRIMARY_INSTALL_INTERRUPTED phase=$phase backup=$backup" >&2
  # Before schema commit, restore service availability only after proving
  # the original ledger. After commit never restore a stale dump or
  # automatically drop schema/roles. Leave workers disabled for review.
  if [[ "$phase" = stopping || "$phase" = precommit || "$phase" = commit-uncertain ]];then
   if [[ "$(scalar 'SELECT count(*) FROM public.schema_migrations' 2>/dev/null || true)" = 38 ]] && [[ "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'" 2>/dev/null || true)" = 0 ]];then
    systemctl start mikrotik-api.service mikrotik-monitor.service mikrotik-retention.timer || true
    echo MKM_PRIMARY_ORIGINAL_SCHEMA_CONFIRMED >&2
   fi
  fi
  if ((hba_changed));then
   echo 'HBA/IDENT may have changed; preserve backups and review. No automatic database restore.' >&2
  fi
 fi
 exit "$rc"
}
trap finish EXIT
trap 'printf "MKM_PRIMARY_INSTALL_FAILED linha %s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
phase=stopping
systemctl stop mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service
systemctl stop "$transport"
for u in mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service "$transport";do
 test "$(systemctl show "$u" -p ActiveState --value)" = inactive
done
phase=precommit
# No terminate_backend. Other primary clients remain a hard blocker.
# Stop only the known transport; never stop its BindsTo hub or target.
residual="$(scalar "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")"
if [[ "$residual" != 0 ]];then
 sql -c "SELECT usename,backend_type,state,count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() GROUP BY 1,2,3 ORDER BY 1,2,3"
 echo MKM_PRIMARY_RESIDUAL_CONNECTIONS_BLOCKED >&2
 exit 1
fi
echo MKM_PRIMARY_WRITERS_QUIESCED_OK
printf '%s\n' "$oldruntime" > "$backup/old-runtime.txt"
runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=2000' pg_dump -w -h /run/postgresql -p 5432 -Fc --create --lock-wait-timeout=5s mikrotik_manager > "$backup/mikrotik_manager.dump"
pg_restore --list "$backup/mikrotik_manager.dump" > "$backup/restore-list.txt"
runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on' pg_dumpall -w -h /run/postgresql -p 5432 --globals-only > "$backup/cluster-globals.sql"
tar -C / -cpf "$backup/runtime-config.tar" -- "${oldruntime#/}" opt/mkm-primary-runtime opt/mikrotik-manager/api/.env etc/mikrotik-manager etc/postgresql/16/main etc/systemd/system etc/nginx
cp -a /etc/postgresql/16/main/pg_hba.conf /etc/postgresql/16/main/pg_ident.conf "$backup/"
chmod 600 "$backup/pg_hba.conf" "$backup/pg_ident.conf"
(cd "$backup" && sha256sum old-runtime.txt mikrotik_manager.dump restore-list.txt cluster-globals.sql runtime-config.tar pg_hba.conf pg_ident.conf > SHA256SUMS && sha256sum -c SHA256SUMS)
test "$(scalar "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")" = 0
echo MKM_PRIMARY_FRESH_CUTOVER_BACKUP_OK
# Rehearsed transaction, no ad hoc SQL modifications.
phase=commit-uncertain
{ cat "$rehearsal/atomic-cutover.sql"; printf '%s\n' 'COMMIT;'; } | sql > "$backup/atomic-commit.log" 2>&1
phase=committed
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 60
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%' AND NOT rolcanlogin")" = 7
sql < "$plan/clone-checks.sql" > "$backup/post-commit-acl.log" 2>&1
echo MKM_PRIMARY_ATOMIC_SCHEMA_060_OK
# Restart original runtime with capture off. Compatibility is checked,
# not assumed; failure stops the installer and requires review.
systemctl start "$transport"
systemctl start mikrotik-api.service mikrotik-monitor.service
ready=0
for i in {1..30};do if health;then ready=1;break;fi;sleep 1;done
test "$ready" = 1
systemctl is-active --quiet mikrotik-monitor.service
systemctl start mikrotik-retention.timer
test "$(readlink -e /opt/mkm-primary-runtime)" = "$oldruntime"
echo MKM_PRIMARY_ORIGINAL_RUNTIME_HEALTH_OK
# Install peer rules while roles remain NOLOGIN; atomic file replacement,
# preserve original owner/mode, validate parse before reload.
phase=peer-config
hba_changed=1
for name in pg_hba.conf pg_ident.conf;do
 target="/etc/postgresql/16/main/$name"
 cmp -s "$plan/$name.before" "$target"
 tmp="$(mktemp "/etc/postgresql/16/main/.$name.mkm.XXXXXX")"
 cat "$plan/$name.proposed" > "$tmp"
 chown --reference="$target" "$tmp";chmod --reference="$target" "$tmp"
 mv -T "$tmp" "$target"
done
test "$(scalar 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')" = 0
test "$(scalar 'SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL')" = 0
test "$(scalar "SELECT count(*) FROM pg_hba_file_rules WHERE 'map=mkm_notification_peer'=ANY(options)")" = 1
test "$(scalar "SELECT count(*) FROM pg_ident_file_mappings WHERE map_name='mkm_notification_peer'")" = 7
test "$(scalar 'SELECT pg_reload_conf()')" = t
sleep 1
# Leave roles NOLOGIN in this installation. Actual positive peer test
# requires a separately authorized LOGIN change and will be grouped
# with activation; prove denied connection now for all seven roles.
for role in "${roles[@]}";do
 if runuser -u "$role" -- env -i PATH=/usr/bin:/bin PGCONNECT_TIMEOUT=3 psql -X -w -h /run/postgresql -p 5432 -U "$role" -d mikrotik_manager -Atqc 'SELECT 1' >"$backup/$role-denied.log" 2>&1;then
  echo 'Unexpected notification login' >&2;exit 1
 fi
done
echo MKM_PRIMARY_PEER_RULES_INSTALLED_NOLOGIN_OK
phase=install-disabled
install -d -m 0755 "$runtime"
runtime_created=1
cp -a "$candidate/release/." "$runtime/"
for u in "${units[@]}";do
 install -m 0644 "$plan/units/$u" "/etc/systemd/system/$u"
 installed+=("$u")
done
unitpaths=()
for u in "${units[@]}";do unitpaths+=("/etc/systemd/system/$u");done
systemd-analyze verify "${unitpaths[@]}" > "$backup/systemd-verify.log" 2>&1
systemctl daemon-reload
for u in "${units[@]}";do
 test "$(systemctl show "$u" -p UnitFileState --value)" = disabled
 test "$(systemctl show "$u" -p ActiveState --value)" = inactive
done
test ! -e "$conf/runtime-reviewed"
test "$(scalar "SELECT NOT capture_enabled FROM public.notification_runtime_control WHERE singleton")" = t
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%' AND NOT rolcanlogin")" = 7
test "$(readlink -e /opt/mkm-primary-runtime)" = "$oldruntime"
health
systemctl is-active --quiet mikrotik-monitor.service
systemctl is-active --quiet mikrotik-retention.timer
systemctl is-active --quiet "$transport"
systemctl is-active --quiet mkm-primary-hub.service
test "$(systemctl show mkm-primary-hub.service -p ActiveEnterTimestampMonotonic --value)" = "$hub_before"
test "$(systemctl show mkm-lab-api.service mkm-lab-monitor.service -p MainPID --value)" = "$lab_before"
echo MKM_PRIMARY_TRANSPORT_HUB_LAB_OK
phase=finished
echo MKM_PRIMARY_SEVEN_DISABLED_UNITS_OK
echo MKM_PRIMARY_EXISTING_SERVICES_HEALTH_OK
echo MKM_STAGE12_PRIMARY_INFRASTRUCTURE_INSTALLED_OK
echo "Backup de corte protegido: $backup"
