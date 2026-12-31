#!/usr/bin/env bash
# Temporary, one-role-at-a-time peer rehearsal on the real primary cluster.
# No providers, workers, notification data writes, HBA changes or permanent LOGIN.
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin GIT_OPTIONAL_LOCKS=0 SYSTEMD_PAGER=cat
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 2
action="$1"; arg="$2"
roles=(mkm_notify_publish mkm_notify_telegram mkm_notify_poll mkm_notify_email mkm_notify_digest mkm_notify_maintenance mkm_notify_enroll)
conf=/etc/mikrotik-manager/notifications
sql(){ runuser -u postgres -- env -i PATH=/usr/bin:/bin LC_ALL=C PGOPTIONS='-c statement_timeout=5000 -c lock_timeout=2000' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"; }
scalar(){ sql -Atq -c "$1"; }
identity(){
 test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = mikrotik_manager:5432:mkm_primary_owner
 test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 60
}
closed(){
 test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%' AND rolcanlogin")" = 0
 test "$(scalar "SELECT count(*) FROM pg_stat_activity WHERE usename LIKE 'mkm_notify_%'")" = 0
}
gates(){
 identity
 test "$(scalar "SELECT NOT capture_enabled FROM public.notification_runtime_control WHERE singleton")" = t
 test ! -e "$conf/runtime-reviewed" && test ! -L "$conf/runtime-reviewed"
 test ! -e /run/mkm-notification-enrollment
 for mode in publisher telegram telegram-poll email digest maintenance enrollment;do
  local flag=MKM_NOTIFICATION_ENABLED unit="mikrotik-notification-$mode.service"
  if [[ "$mode" = enrollment ]];then flag=MKM_NOTIFICATION_ENROLLMENT_ENABLED;unit=mikrotik-enrollment-broker.service;fi
  test "$(cat "$conf/$mode.env")" = "$flag=0"
  test "$(systemctl show "$unit" -p ActiveState --value)" = inactive
  test "$(systemctl show "$unit" -p UnitFileState --value)" = disabled
 done
 test "$(scalar "SELECT count(*) FROM pg_authid WHERE rolname LIKE 'mkm_notify_%' AND rolpassword IS NULL AND NOT rolsuper AND NOT rolinherit AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls")" = 7
 test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 7
 test "$(scalar "SELECT count(*) FROM pg_auth_members WHERE roleid IN (SELECT oid FROM pg_roles WHERE rolname LIKE 'mkm_notify_%') OR member IN (SELECT oid FROM pg_roles WHERE rolname LIKE 'mkm_notify_%')")" = 0
}
baseline(){
 systemctl show mikrotik-api.service mikrotik-monitor.service mkm-primary-monitor-transport.service mkm-lab-api.service mkm-lab-monitor.service -p MainPID --value
 systemctl show mkm-primary-hub.service -p ActiveEnterTimestampMonotonic --value
 readlink -e /opt/mkm-primary-runtime
}
health(){ test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)" = 200; }
# The service owns a root-only journal. Record intent BEFORE ALTER ROLE,
# so ExecStopPost can close a role even if the runner is killed.
validate_work(){
 [[ "$arg" =~ ^/root/mkm-backups/etapa12-peer\.[A-Za-z0-9]+$ ]]
 test -d "$arg" && test ! -L "$arg"
 test "$(stat -c '%u:%g:%a' "$arg")" = 0:0:700
 work="$arg"
}
close_pending(){
 if [[ -e "$work/pending-role" ]];then
  local role
  role="$(cat "$work/pending-role")"
  case "$role" in
   mkm_notify_publish|mkm_notify_telegram|mkm_notify_poll|mkm_notify_email|mkm_notify_digest|mkm_notify_maintenance|mkm_notify_enroll);;
   *) return 1;;
  esac
  identity
  sql -q -c "ALTER ROLE $role NOLOGIN" >/dev/null
  test "$(scalar "SELECT NOT rolcanlogin FROM pg_roles WHERE rolname='$role'")" = t
  rm -f -- "$work/pending-role"
  echo MKM_PRIMARY_PEER_ROLE_CLOSED "$role"
 fi
}
if [[ "$action" = INTERNAL-CLEANUP ]];then
 validate_work
 close_pending
 closed
 echo MKM_PRIMARY_PEER_CLEANUP_OK
 exit 0
fi
if [[ "$action" = INTERNAL-RUN ]];then
 validate_work
 trap 'rc=$?; trap - EXIT; if ! close_pending;then rc=1;fi;exit "$rc"' EXIT
 trap 'exit 130' INT
 trap 'exit 143' TERM
 gates
 closed
 test ! -e "$work/pending-role"
 before="$(baseline)"
 health
 # No secrets or env inherited; force read-only queries and finite timeouts.
 client(){
  local osuser="$1" dbuser="$2" host="$3" database="$4";shift 4
  runuser -u "$osuser" -- env -i PATH=/usr/bin:/bin LC_ALL=C PGCONNECT_TIMEOUT=3 PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=3000' psql -X -w -h "$host" -p 5432 -U "$dbuser" -d "$database" -v ON_ERROR_STOP=1 -Atq "$@"
 }
 deny(){
  local tag="$1" pattern="$2";shift 2
  if client "$@" >"$work/$tag.log" 2>&1;then echo "Unexpected access: $tag" >&2;exit 1;fi
  grep -Eq "$pattern" "$work/$tag.log"
 }
 for role in "${roles[@]}";do
  test "$(id -u "$role")" != 0
  test "$(id -Gn "$role")" = "$role"
  deny "$role-before" 'not permitted to log in' "$role" "$role" /run/postgresql mikrotik_manager -c 'SELECT 1'
  printf '%s\n' "$role" > "$work/pending-role"
  sql -q -c "ALTER ROLE $role LOGIN" >/dev/null
  test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%' AND rolcanlogin")" = 1
  # Successful real peer session, same UID/role, correct primary DB,
  # no TCP, no privileged role or grants to sensitive fields.
  result="$(client "$role" "$role" /run/postgresql mikrotik_manager -c "SELECT current_user||':'||session_user||':'||current_database()||':'||current_setting('port')||':'||(inet_server_addr() IS NULL)::text||':'||(NOT has_column_privilege(current_user,'public.users','password_hash','SELECT') AND NOT has_table_privilege(current_user,'public.monitoring_settings','SELECT') AND NOT has_table_privilege(current_user,'public.notification_runtime_control','UPDATE') AND NOT has_schema_privilege(current_user,'public','CREATE'))::text")"
  test "$result" = "$role:$role:mikrotik_manager:5432:true:true"
  deny "$role-password-hash" 'permission denied' "$role" "$role" /run/postgresql mikrotik_manager -c 'SELECT password_hash FROM public.users LIMIT 0'
  deny "$role-monitor-settings" 'permission denied' "$role" "$role" /run/postgresql mikrotik_manager -c 'SELECT 1 FROM public.monitoring_settings LIMIT 0'
  # Test every other notification OS identity against this enabled role.
  for other in "${roles[@]}" mikrotik-api;do
   [[ "$other" != "$role" ]] || continue
   deny "$role-from-$other" 'Peer authentication failed' "$other" "$role" /run/postgresql mikrotik_manager -c 'SELECT 1'
  done
  deny "$role-other-db" 'pg_hba.conf rejects connection' "$role" "$role" /run/postgresql postgres -c 'SELECT 1'
  deny "$role-tcp4" 'pg_hba.conf rejects connection' "$role" "$role" 127.0.0.1 mikrotik_manager -c 'SELECT 1'
  # IPv6 may be unbound on this host. Accept only explicit HBA reject
  # or connection refused, and distinguish those cases in the report.
  deny "$role-tcp6" 'pg_hba.conf rejects connection|Connection refused' "$role" "$role" ::1 mikrotik_manager -c 'SELECT 1'
  if grep -Fq 'pg_hba.conf rejects connection' "$work/$role-tcp6.log";then
   echo MKM_PRIMARY_PEER_IPV6_HBA_REJECT "$role"
  else echo MKM_PRIMARY_PEER_IPV6_NOT_LISTENING "$role";fi
  close_pending
  closed
  deny "$role-after" 'not permitted to log in' "$role" "$role" /run/postgresql mikrotik_manager -c 'SELECT 1'
  echo MKM_PRIMARY_PEER_ROLE_OK "$role"
 done
 gates
 closed
 test "$(baseline)" = "$before"
 health
 echo MKM_PRIMARY_PEER_PRODUCTION_UNCHANGED_OK
 echo MKM_PRIMARY_PEER_ALL_SEVEN_OK
 exit 0
fi
test "$action" = TEST-PRIMARY-PEER-TEMPORARY
candidate="$arg"
[[ "$candidate" =~ ^/opt/mkm-notification-stage\.[A-Za-z0-9]+$ ]]
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env && test -z "$(git status --porcelain)"
exec 9>/run/lock/mkm-notification-cutover.lock
flock -n 9
for d in /opt "$candidate" "$candidate/plan" /root/mkm-backups;do
 test -d "$d" && test ! -L "$d" && test "$(stat -c %u "$d")" = 0
 m="$(stat -c %a "$d")"; (( (8#$m & 022) == 0 ))
done
test "$(cat "$candidate/plan/revision.txt")" = 8559ae757e8697566c41c2ef0ffa8c59cf9c81e2
(cd "$candidate" && sha256sum --strict -c plan/SHA256SUMS >/dev/null)
for name in pg_hba.conf pg_ident.conf;do
 cmp -s "$candidate/plan/$name.proposed" "/etc/postgresql/16/main/$name"
done
test "$(scalar 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')" = 0
test "$(scalar 'SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL')" = 0
gates
closed
health
work="$(mktemp -d /root/mkm-backups/etapa12-peer.XXXXXX)"
chmod 700 "$work"
# Root-only reviewed script copy, independent of checkout changes during run.
install -m 0700 "$0" "$work/peer-runner.sh"
# The copy uses absolute working directory; its internal actions do not
# need the checkout. systemd timeout and ExecStopPost provide a second
# cleanup path for runner death. Host crash remains a residual risk.
unit="mkm-primary-peer-test-$(openssl rand -hex 6).service"
echo "Registro protegido: $work"
systemd-run --quiet --wait --collect --pipe --unit="$unit" \
 --property=Type=oneshot --property=TimeoutStartSec=240s --property=TimeoutStopSec=30s \
 --property="ExecStopPost=/usr/bin/bash $work/peer-runner.sh INTERNAL-CLEANUP $work" \
 /usr/bin/bash "$work/peer-runner.sh" INTERNAL-RUN "$work"
test ! -e "$work/pending-role"
gates
closed
echo MKM_STAGE12_9_5C_PEER_HOMOLOGATION_OK
