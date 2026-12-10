#!/usr/bin/env bash
# Physical lab only. Stage 1: backup + 030..032 + lab scope + restricted grants.
# No service restarts, HBA edits, credentials, operator enrollment or API flags.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test "${1:-}" = 'LAB-FINAL-3-4'
test "$(pwd -P)" != /opt/mikrotik-manager/api
test "$(pwd -P)" != /opt/mkm-routeros-lab
for cmd in psql pg_dump pg_restore runuser systemctl ip nc flock; do
    command -v "$cmd" >/dev/null
done
exec 9>/run/lock/mkm-physical-gateway-db.lock
flock -n 9
umask 077
db=mkm_routeros_lab
port=55432
psql_lab() {
    runuser -u postgres -- env PGOPTIONS='-c lock_timeout=5000 -c statement_timeout=60000' \
        psql -X -w -h /run/postgresql -p "$port" -d "$db" -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = "$db:$port:postgres"
test "$(systemctl show mkm-lab-api.service -p User --value)" = mkm_lab_api
test "$(systemctl show mkm-lab-api.service -p WorkingDirectory --value)" = /opt/mkm-routeros-lab
test "$(scalar "SELECT count(*) FROM public.equipments e JOIN public.provisioning_reservations r ON r.id=e.provisioning_reservation_id JOIN public.provisioning_activations a ON a.reservation_id=r.id AND a.equipment_id=e.id JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id WHERE e.id=3 AND r.id=4 AND e.host='10.10.0.4' AND host(r.address)='10.10.0.4' AND r.state='key_received' AND w.desired_state='present' AND w.observed_state='installed' AND w.error_code IS NULL AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d WHERE d.reservation_id=r.id) AND NOT EXISTS(SELECT 1 FROM public.provisioning_lifecycle l WHERE l.reservation_id=r.id)")" = 1
ip netns exec mkm-vpn nc -z -w 3 10.10.0.4 8291
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 29
test "$(scalar "SELECT max(version) FROM public.schema_migrations")" = 029_maintenance_key_gc.sql
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname='mkm_gateway_transport'")" = 0
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname='mkm_lab_api' AND rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls")" = 1
test "$(scalar "SELECT count(*) FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='postgres'")" = 1
backup="$(mktemp -d /root/mkm-gateway-lab-backup.XXXXXX)"
echo "LAB_BACKUP_DIR=$backup"
runuser -u postgres -- pg_dump -w -h /run/postgresql -p "$port" -d "$db" -Fc > "$backup/mkm_routeros_lab.dump"
test -s "$backup/mkm_routeros_lab.dump"
pg_restore --list "$backup/mkm_routeros_lab.dump" > "$backup/restore-list.txt"
test -s "$backup/restore-list.txt"
sha256sum "$backup/mkm_routeros_lab.dump" > "$backup/SHA256SUMS"
echo GATEWAY_LAB_DB_BACKUP_OK
# Remove migration-local transaction delimiters only after checking them.
# All three migrations and the lab scope/grants commit as one transaction.
files=(migrations/030_administrative_gateway.sql migrations/031_gateway_lifecycle_fence.sql migrations/032_gateway_revocation_recovery.sql)
for f in "${files[@]}"; do
    test "$(head -n 1 "$f")" = 'BEGIN;'
    test "$(tail -n 1 "$f")" = 'COMMIT;'
done
{
    printf '%s\n' 'BEGIN;' "SET LOCAL lock_timeout='5s';" "SET LOCAL statement_timeout='60s';"
    printf '%s\n' 'LOCK TABLE public.schema_migrations IN SHARE ROW EXCLUSIVE MODE;'
    cat <<'SQL'
DO $check$
BEGIN
 IF (SELECT count(*) FROM public.schema_migrations)<>29 OR
    (SELECT max(version) FROM public.schema_migrations)<>'029_maintenance_key_gc.sql'
 THEN RAISE EXCEPTION 'Unexpected migration state'; END IF;
END $check$;
SQL
    for f in "${files[@]}"; do sed '1d;$d' "$f"; done
    cat <<'SQL'
-- Deliberately local constraint, not a universal migration.
ALTER TABLE public.gateway_sessions ADD CONSTRAINT gateway_physical_lab_scope
 CHECK(equipment_id=3 AND reservation_id=4 AND protocol='winbox');
CREATE ROLE mkm_gateway_transport NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- Remove any direct default privileges on these new objects.
REVOKE ALL ON public.gateway_sessions,public.gateway_operators FROM mkm_lab_api,mkm_gateway_transport;
REVOKE ALL ON SEQUENCE public.gateway_sessions_id_seq FROM PUBLIC,mkm_lab_api,mkm_gateway_transport;
REVOKE ALL ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea),
 public.mkm_gateway_live(bigint),public.mkm_gateway_end(bigint,text),
 public.mkm_gateway_start_allowed(),public.mkm_gateway_recover_offline(bigint[],text)
 FROM mkm_lab_api;
GRANT CONNECT ON DATABASE mkm_routeros_lab TO mkm_gateway_transport;
GRANT USAGE ON SCHEMA public TO mkm_gateway_transport;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea) TO mkm_lab_api;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea),
 public.mkm_gateway_live(bigint),public.mkm_gateway_end(bigint,text),
 public.mkm_gateway_start_allowed() TO mkm_gateway_transport;
DO $check$
BEGIN
 IF has_function_privilege('mkm_lab_api','public.mkm_gateway_claim(bigint,bigint,bytea)','EXECUTE')
 OR has_function_privilege('mkm_lab_api','public.mkm_gateway_end(bigint,text)','EXECUTE')
 OR has_function_privilege('mkm_lab_api','public.mkm_gateway_recover_offline(bigint[],text)','EXECUTE')
 OR has_function_privilege('mkm_gateway_transport','public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea)','EXECUTE')
 OR has_table_privilege('mkm_gateway_transport','public.gateway_sessions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_table_privilege('mkm_gateway_transport','public.gateway_operators','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_table_privilege('mkm_lab_api','public.gateway_sessions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_table_privilege('mkm_lab_api','public.gateway_operators','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR public.mkm_gateway_target(3,4,'winbox') IS NULL
 OR NOT public.mkm_gateway_start_allowed()
 OR EXISTS(SELECT 1 FROM public.gateway_operators)
 OR EXISTS(SELECT 1 FROM public.gateway_sessions)
 THEN RAISE EXCEPTION 'Unexpected gateway privilege or state'; END IF;
END $check$;
COMMIT;
SQL
} | psql_lab -q
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 32
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 0
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname='mkm_gateway_transport' AND NOT rolcanlogin")" = 1
echo GATEWAY_LAB_MIGRATIONS_030_032_OK
echo GATEWAY_LAB_SCOPE_GRANTS_OK
# Non-secret metadata for the next controlled deployment stage.
echo '===== LAB HBA ====='
psql_lab -Atq -c "SHOW hba_file"
psql_lab -Atq -c "SHOW config_file"
echo '===== ACTIVE LAB USER IDS ====='
psql_lab -Atq -c "SELECT id FROM public.users WHERE is_active ORDER BY id"
echo GATEWAY_LAB_DB_STAGE_OK
