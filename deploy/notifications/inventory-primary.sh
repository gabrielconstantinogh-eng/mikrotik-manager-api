#!/usr/bin/env bash
# Read-only inventory. Never source .env, print command lines or secret contents.
set -Eeuo pipefail
umask 077
export LC_ALL=C
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test "$(git branch --show-current)" = feature/stage-12-notifications
export GIT_OPTIONAL_LOCKS=0
test -z "$(git status --porcelain)"
echo '===== CANDIDATO ====='
git rev-parse HEAD
echo '===== HOST / RECURSOS ====='
awk -F= '$1=="PRETTY_NAME"{print}' /etc/os-release
uname -rm
printf 'CPU: '; nproc
free -m
df -hP / /opt /var/lib/postgresql
df -iP / /opt /var/lib/postgresql
printf 'Node sistema: '; /usr/bin/node --version
printf 'Uptime: '; uptime -p
echo '===== SERVICOS ====='
units=(mikrotik-api.service mikrotik-monitor.service mikrotik-retention.service mikrotik-retention.timer postgresql.service nginx.service mkm-primary-runtime.target mkm-primary-hub.service mkm-primary-monitor-transport.service mkm-lab-api.service mkm-lab-monitor.service mikrotik-gateway-broker.service mikrotik-enrollment-broker.service)
for mode in publisher telegram telegram-poll email digest maintenance;do units+=("mikrotik-notification-$mode.service");done
for u in "${units[@]}";do
 printf '%s ' "$u"
 systemctl show "$u" -p LoadState -p ActiveState -p SubState -p UnitFileState -p User -p Group -p MainPID -p MemoryCurrent | paste -sd '|' -
done
for u in mikrotik-api.service mikrotik-monitor.service mikrotik-retention.service;do
 echo "--- $u"
 systemctl show "$u" -p User -p Group -p SupplementaryGroups -p WorkingDirectory -p FragmentPath -p DropInPaths -p MainPID -p MemoryCurrent -p MemoryMax -p TasksCurrent
 # Read the process argv privately and print only an absolute JS path
 # under /opt, never raw ExecStart/arguments/environment.
 pid="$(systemctl show "$u" -p MainPID --value)"
 if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && [[ -r "/proc/$pid/cmdline" ]];then
  python3 - "$pid" <<'PY'
import re,sys
try:
    args=open('/proc/'+sys.argv[1]+'/cmdline','rb').read().split(b'\0')
    paths=[a.decode('ascii') for a in args if re.fullmatch(rb'/opt/[A-Za-z0-9_./-]+/src/(app|monitor|retention)\.js',a)]
    print('RuntimeEntry='+(','.join(paths) if paths else 'not_identified'))
except (OSError,UnicodeError):
    print('RuntimeEntry=unavailable')
PY
 fi
done
echo '===== CHECKOUT / ARQUIVOS (METADADOS) ====='
prod=/opt/mikrotik-manager/api
if [[ -d "$prod/.git" ]];then
 git -c safe.directory="$prod" -C "$prod" rev-parse HEAD
 git -c safe.directory="$prod" -C "$prod" branch --show-current
 printf 'Dirty entries: '
 git -c safe.directory="$prod" -C "$prod" status --porcelain | wc -l
else echo 'Primary checkout not found';fi
meta(){
 local p="$1"
 if [[ -e "$p" || -L "$p" ]];then stat -c '%F %U:%G %a %n' -- "$p";else printf 'ABSENT %s\n' "$p";fi
}
for p in "$prod" "$prod/.env" /opt/mkm-primary-runtime /opt/mikrotik-manager/notification-runtime /opt/mkm-notification-runtime /etc/mikrotik-manager/primary /etc/mikrotik-manager/notifications /etc/mikrotik-manager/notifications/runtime-reviewed /run/mkm-notification-enrollment/broker.sock;do meta "$p";done
for n in vault-encryption vault-lookup telegram-token telegram-bot-id brevo-key brevo-sender;do meta "/etc/mikrotik-manager/notifications/$n";done
echo '===== IDENTIDADES OS ====='
for u in mikrotik-api mkm_notify_publish mkm_notify_telegram mkm_notify_poll mkm_notify_email mkm_notify_digest mkm_notify_maintenance mkm_notify_enroll;do
 if getent passwd "$u" >/dev/null;then getent passwd "$u" | awk -F: '{print $1,"uid="$3,"gid="$4,"shell="$7}';id -Gn "$u"
 else echo "ABSENT $u";fi
done
echo '===== POSTGRES CLUSTERS ====='
pg_lsclusters
echo '===== POSTGRES PRIMARY READ ONLY ====='
# Fixed local Unix socket, never environment-specified remote connection.
# Startup options and transaction force read-only; no user or device values.
sql(){ runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000 -c search_path=pg_catalog,public' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"; }
sql <<'SQL'
BEGIN READ ONLY;
SELECT current_database() AS db,current_setting('server_version') AS version,current_setting('port') AS port,inet_server_addr() IS NULL AS unix_socket,pg_size_pretty(pg_database_size(current_database())) AS size,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database();
SELECT name,setting FROM pg_settings WHERE name IN ('data_directory','config_file','hba_file','ident_file','unix_socket_directories','max_connections','shared_buffers','work_mem','wal_level','archive_mode') ORDER BY name;
SELECT nspname,pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname='public';
SELECT rolname,rolcanlogin,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname IN ('mikrotik_manager','mkm_primary_owner') OR rolname LIKE 'mkm_notify_%' OR rolname LIKE 'mkm_primary_%' ORDER BY rolname;
SELECT pg_get_userbyid(roleid) AS granted_role,pg_get_userbyid(member) AS member,admin_option FROM pg_auth_members WHERE pg_get_userbyid(roleid) IN ('mikrotik_manager','mkm_primary_owner') OR pg_get_userbyid(member)='mikrotik_manager' OR pg_get_userbyid(member) LIKE 'mkm_notify_%' ORDER BY 1,2;
SELECT count(*) AS migration_count,min(version) AS first,max(version) AS last FROM public.schema_migrations;
SELECT version FROM public.schema_migrations ORDER BY version;
SELECT pg_get_userbyid(c.relowner) AS owner,count(*) AS tables FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') GROUP BY 1 ORDER BY 1;
SELECT c.relname,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity AS rls,pg_size_pretty(pg_total_relation_size(c.oid)) AS size FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND (c.relname IN ('users','equipments','monitoring_settings','monitoring_events','schema_migrations') OR c.relname LIKE 'notification_%' OR c.relname='telegram_update_receipts') ORDER BY c.relname;
SELECT count(*) AS users_total FROM public.users;
SELECT count(*) AS equipments_total FROM public.equipments;
SELECT count(*) AS monitoring_enabled FROM public.monitoring_settings WHERE enabled;
SELECT count(*) AS connections,count(*) FILTER(WHERE state='active') AS active FROM pg_stat_activity WHERE datname=current_database();
-- Never print HBA option values, addresses, raw errors or unrelated role names.
SELECT type,auth_method,count(*) AS rules FROM pg_hba_file_rules GROUP BY 1,2 ORDER BY 1,2;
SELECT count(*) FILTER(WHERE error IS NOT NULL) AS hba_errors,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM unnest(user_name) AS u(name) WHERE u.name LIKE 'mkm_notify_%')) AS notification_role_rules,count(*) FILTER(WHERE 'map=mkm_primary_peer'=ANY(options)) AS primary_peer_rules,count(*) FILTER(WHERE 'map=mkm_notification_peer'=ANY(options)) AS notification_peer_rules FROM pg_hba_file_rules;
SELECT to_regclass('pg_catalog.pg_ident_file_mappings') IS NOT NULL AS has_ident_view \gset
\if :has_ident_view
SELECT count(*) FILTER(WHERE error IS NOT NULL) AS ident_errors,count(*) FILTER(WHERE map_name='mkm_primary_peer') AS primary_maps,count(*) FILTER(WHERE map_name='mkm_notification_peer') AS notification_maps FROM pg_ident_file_mappings;
\else
\echo ident_view=unavailable
\endif
SELECT to_regclass('public.notification_runtime_control') IS NOT NULL AS has_capture_control \gset
\if :has_capture_control
SELECT singleton,capture_enabled FROM public.notification_runtime_control;
\else
\echo notification_runtime_control=ABSENT
\endif
ROLLBACK;
SQL
echo '===== BACKUP EXISTENTE (METADADOS, SEM CONTEUDO) ====='
if [[ -d /root/mkm-backups ]];then
 # No traversal of backup files, no checksums, no restore during inventory.
 find /root/mkm-backups -mindepth 1 -maxdepth 1 -type d -printf '%TY-%Tm-%Td %TH:%TM %f\n' | sort -r | head -15 || true
else echo 'Backup directory absent';fi
echo '===== HEALTH LOCAL ====='
# Only HTTP status, never body or authorization.
curl --noproxy '*' --max-time 5 -sS -o /dev/null -w 'health_http=%{http_code}\n' http://127.0.0.1:3000/health || echo 'health_unavailable'
echo MKM_STAGE12_9_1_INVENTORY_OK
