#!/usr/bin/env bash
# Disposable PostgreSQL 16 only. Never contacts the host database.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test -z "$(git status --porcelain)"
docker image inspect postgres:16 >/dev/null
cid=''
live_dir=''
live_pid=''
cleanup(){
 if [[ -n "$live_pid" ]];then kill "$live_pid" 2>/dev/null || true;fi
 if [[ -n "$live_pid" ]];then wait "$live_pid" 2>/dev/null || true;fi
 if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null || true; fi
 if [[ -n "$live_dir" ]];then rm -rf -- "$live_dir";fi
}
trap cleanup EXIT
# Report the failing source location without printing commands or secrets.
trap 'rc=$?; printf "LAB FAILED: %s:%s (exit %s)\\n" "${BASH_SOURCE[0]}" "$LINENO" "$rc" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
password="$(openssl rand -hex 24)"
if [[ "${MKM_NOTIFICATION_PROCESS_LAB:-0}" = 1 ]]; then
 # Keep container PID 1 independent of postmaster; --rm would otherwise
 # destroy the laboratory when PostgreSQL stops. Original image entrypoint
 # still initializes PGDATA exactly as usual.
 cid="$(docker run --rm -d --network none --pull never -e POSTGRES_PASSWORD="$password" --entrypoint /bin/bash postgres:16 -c '
  set -e
  /usr/local/bin/docker-entrypoint.sh postgres &
  child=$!
  trap "kill -TERM $child 2>/dev/null || true; exit 0" TERM INT
  wait "$child" || exit $?
  # A clean pg_ctl stop is expected during the restart exercise.
  while :; do sleep 1; done
 ')"
else
 cid="$(docker run --rm -d --network none --pull never -e POSTGRES_PASSWORD="$password" postgres:16)"
fi
ready=0
for i in {1..60}; do
 if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then ready=1; break; fi
 sleep 1
done
test "$ready" = 1
sql(){ local db="$1"; shift; docker exec -i "$cid" psql -X -U postgres -v ON_ERROR_STOP=1 -d "$db" "$@"; }
sql postgres -c 'CREATE ROLE mikrotik_manager LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
sql postgres -c 'CREATE DATABASE mikrotik_manager OWNER mikrotik_manager'
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
 base="${migration##*/}"
 [[ "$base" < '037_' ]] || continue
 { printf '%s\n' 'SET ROLE mikrotik_manager;' 'SET search_path TO public,pg_catalog;'; cat "$migration"; } | sql mikrotik_manager -q >/dev/null
done
docker exec "$cid" mkdir -p /tmp/mkm-acl
for file in rehearse-primary-ownership.sql primary-api-grants.sql primary-technical-grants.sql primary-peer.hba.conf primary-peer.ident.conf; do
 docker cp "deploy/stable/$file" "$cid:/tmp/mkm-acl/$file"
done
echo '===== OWNERSHIP AND GRANTS ====='
sql mikrotik_manager -f /tmp/mkm-acl/rehearse-primary-ownership.sql
test "$(sql mikrotik_manager -Atq -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_primary_%'")" = 0
test "$(sql mikrotik_manager -Atq -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = mikrotik_manager
echo MKM_PRIMARY_ROLLBACK_VERIFIED
# Commit only in this network-isolated throwaway container to test actual login.
docker exec "$cid" sh -ec "sed 's/^ROLLBACK;$/COMMIT;/' /tmp/mkm-acl/rehearse-primary-ownership.sql | sed '/^\\\\echo MKM_PRIMARY_OWNERSHIP_ROLLED_BACK$/d' > /tmp/mkm-acl/disposable-commit.sql"
sql mikrotik_manager -f /tmp/mkm-acl/disposable-commit.sql
# Exercise the real activation locking contract under the restricted API role.
# Empty relations still require row-lock privileges at query planning time.
sql mikrotik_manager <<'SQL'
BEGIN;
SET LOCAL ROLE mikrotik_manager;
LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
SELECT reservation_id FROM public.provisioning_bootstrap_sessions WHERE false FOR UPDATE;
SELECT r.id FROM public.provisioning_reservations r
 JOIN public.provisioning_bootstrap_credentials k ON k.reservation_id=r.id
 JOIN public.provisioning_bootstrap_csrs j ON j.reservation_id=r.id
 JOIN public.provisioning_certificates c ON c.id=j.certificate_id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 WHERE false FOR SHARE OF r,k,j,c,w,p;
ROLLBACK;
DO $acl$
BEGIN
 IF has_column_privilege('mikrotik_manager','public.provisioning_bootstrap_credentials','password_ciphertext','UPDATE')
 OR has_column_privilege('mikrotik_manager','public.provisioning_bootstrap_csrs','csr_pem','UPDATE')
 OR has_column_privilege('mikrotik_manager','public.provisioning_certificates','fingerprint_sha256','UPDATE')
 OR has_column_privilege('mikrotik_manager','public.provisioning_certificates','revoked_at','UPDATE')
 OR has_column_privilege('mikrotik_manager','public.provisioning_certificates','not_after','UPDATE')
 THEN RAISE EXCEPTION 'Unexpected activation write privilege'; END IF;
END $acl$;
SQL
echo MKM_PRIMARY_ACTIVATION_LOCKS_OK
# Migration 037 must be rehearsed after the primary ownership transfer.
# Use the same NOLOGIN owner as production; never grant the API migration rights.
echo '===== EARLY TLS RENEWAL ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/037_certificate_early_renewal.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/certificates/earlyRenewal.primary.postgres.sql
echo '===== ACTIVATION LEAST PRIVILEGE ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/038_activation_lock_privileges.sql; } | sql mikrotik_manager
# The previous fixture rolled back rows, not sequence increments.
# Reset ONLY the known empty fixture tables in this disposable database.
sql mikrotik_manager <<'SQL'
DO $fixture_reset$ DECLARE t text; seq text; n bigint; BEGIN
 FOREACH t IN ARRAY ARRAY['users','provisioning_reservations','provisioning_certificates'] LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',t) INTO n;
  IF n<>0 THEN RAISE EXCEPTION 'Fixture table not empty: %',t; END IF;
  seq:=pg_get_serial_sequence('public.'||t,'id');
  PERFORM setval(seq::regclass,1,false);
 END LOOP;
END $fixture_reset$;
SQL
sql mikrotik_manager < tests/bootstrap/activationPrivileges.primary.postgres.sql
echo '===== WAN DIAGNOSTICS AND TRANSITIONS ====='
for migration in migrations/039_monitoring_wan_state.sql migrations/040_monitoring_wan_transitions.sql; do
 { printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat "$migration"; } | sql mikrotik_manager
done
sql mikrotik_manager < tests/monitoring/network/wanState.primary.postgres.sql
echo MKM_WAN_SCHEMA_ACL_OK
echo '===== NOTIFICATION OUTBOX FOUNDATION ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/041_notification_outbox_foundation.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/outbox.primary.postgres.sql
sql mikrotik_manager < tests/notifications/outboxLifecycle.primary.postgres.sql
echo '===== RECIPIENT BINDINGS / VAULT ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/042_notification_recipient_bindings.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/recipientBindings.primary.postgres.sql
echo MKM_STAGE12_3_OUTBOX_ACL_OK

echo '===== TELEGRAM UPDATE RECEIPTS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/043_telegram_update_receipts.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/telegramReceipts.primary.postgres.sql

echo '===== EMAIL DIGEST SCHEDULE ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/044_email_digest_schedule.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/digestSchedule.primary.postgres.sql

echo '===== EMAIL DELIVERY OUTBOX ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/045_email_delivery_outbox.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/emailDelivery.primary.postgres.sql

echo '===== NOTIFICATION TRANSITION CAPTURE ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/046_notification_transition_capture.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/transitionCapture.primary.postgres.sql
echo '===== NOTIFICATION WORKER ROLES (NOLOGIN) ====='
sql mikrotik_manager < deploy/notifications/worker-roles.sql
sql mikrotik_manager < tests/notifications/workerRoles.primary.postgres.sql

echo '===== NOTIFICATION RATE LIMITS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/047_notification_rate_limits.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/worker-rate-grants.sql
sql mikrotik_manager < tests/notifications/rateLimits.primary.postgres.sql

echo '===== NOTIFICATION RETENTION ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/048_notification_retention.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/worker-retention-grants.sql
sql mikrotik_manager < tests/notifications/retention.primary.postgres.sql

echo '===== NOTIFICATION EQUIPMENT SCOPE ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/049_notification_equipment_scope.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/worker-scope-grants.sql
sql mikrotik_manager < tests/notifications/equipmentScope.primary.postgres.sql

echo '===== NOTIFICATION WORKER CONTRACTS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/050_notification_worker_contracts.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/worker-contract-grants.sql
sql mikrotik_manager < tests/notifications/workerContracts.primary.postgres.sql

echo '===== NOTIFICATION EQUIPMENT LIFECYCLE ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/051_notification_equipment_lifecycle.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/equipmentLifecycle.primary.postgres.sql

echo '===== NOTIFICATION RUNTIME WIRING ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/052_notification_runtime_wiring.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/worker-runtime-grants.sql

echo '===== NOTIFICATION COVERAGE GUARDS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/053_notification_digest_coverage.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/digestCoverage.primary.postgres.sql

echo '===== NOTIFICATION SCOPE REVOCATION ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/054_notification_scope_revocation.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/scopeRevocation.primary.postgres.sql

echo '===== NOTIFICATION DIGEST STATE GAPS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/055_notification_digest_state_gaps.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/digestStateGaps.primary.postgres.sql

echo '===== NOTIFICATION DIGEST MATERIALIZATION ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/056_notification_digest_materialization.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/worker-materialization-grants.sql
sql mikrotik_manager < tests/notifications/digestMaterialization.primary.postgres.sql

echo '===== NOTIFICATION API READ CONTRACTS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/057_notification_api_read_contracts.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/apiReadContracts.primary.postgres.sql

echo '===== NOTIFICATION API CONFIGURATION ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/058_notification_api_configuration.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/apiConfiguration.primary.postgres.sql

echo '===== NOTIFICATION ENROLLMENT CONTRACTS ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/059_notification_enrollment_contracts.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/enrollment-role.sql
sql mikrotik_manager < tests/notifications/enrollmentContracts.primary.postgres.sql
sql mikrotik_manager < tests/notifications/apiEnrollmentLifecycle.primary.postgres.sql

echo '===== TELEGRAM START BUDGET ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/060_notification_telegram_start.sql; } | sql mikrotik_manager
sql mikrotik_manager < deploy/notifications/telegram-start-grants.sql
sql mikrotik_manager < tests/notifications/telegramStart.primary.postgres.sql

# Explicit mappings for each technical OS account, including root enrollment.
docker exec "$cid" sh -ec '
 while read -r map os role; do
  case "$map" in mkm_primary_peer) ;; *) continue;; esac
  if [ "$os" != root ]; then useradd -M -s /usr/sbin/nologin "$os"; fi
 done < /tmp/mkm-acl/primary-peer.ident.conf
 cat /tmp/mkm-acl/primary-peer.ident.conf >> "$PGDATA/pg_ident.conf"
 { cat /tmp/mkm-acl/primary-peer.hba.conf; cat "$PGDATA/pg_hba.conf"; } > "$PGDATA/pg_hba.conf.new"
 cat "$PGDATA/pg_hba.conf.new" > "$PGDATA/pg_hba.conf"
 rm "$PGDATA/pg_hba.conf.new"
'
sql postgres -c 'SELECT pg_reload_conf()'
test "$(sql postgres -Atq -c 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')" = 0
test "$(sql postgres -Atq -c 'SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL')" = 0
# Enable logins only in the disposable fixture after config validation.
roles="$(docker exec "$cid" awk '$1=="mkm_primary_peer"{print $2 ":" $3}' /tmp/mkm-acl/primary-peer.ident.conf)"
peer(){ local os="$1" role="$2" db="$3"; shift 3; docker exec -u "$os" "$cid" psql -X -w -h /var/run/postgresql -U "$role" -d "$db" -v ON_ERROR_STOP=1 "$@"; }
deny(){ local result; if result="$("$@" 2>&1)"; then echo "Unexpected successful access" >&2; exit 1; fi; printf '%s\n' "$result" | grep -Eq 'FATAL:.*(authentication failed|rejects connection|not permitted to log in|no pg_hba.conf entry)'; }
for pair in $roles; do
 os="${pair%%:*}"; role="${pair#*:}"
 sql postgres -c "ALTER ROLE $role LOGIN"
done
for pair in $roles; do
 os="${pair%%:*}"; role="${pair#*:}"
 test "$(peer "$os" "$role" mikrotik_manager -Atq -c 'SELECT current_user')" = "$role"
 deny peer "$os" "$role" postgres -Atq -c 'SELECT current_user'
 deny peer "$os" mkm_primary_owner mikrotik_manager -Atq -c 'SELECT current_user'
 if [[ "$role" != mkm_primary_transport ]]; then
  deny peer "$os" mkm_primary_transport mikrotik_manager -Atq -c 'SELECT current_user'
 fi
 deny docker exec -e PGPASSWORD="$password" "$cid" psql -X -w -h 127.0.0.1 -U "$role" -d mikrotik_manager -Atq -c 'SELECT current_user'
done
test "$(peer mkm_primary_renewal_verify mkm_primary_renewal_verify mikrotik_manager -Atq -c 'SET ROLE mkm_primary_cert_verifier; SELECT current_user')" = mkm_primary_cert_verifier
echo MKM_PRIMARY_PEER_ISOLATION_OK
echo '===== NOTIFICATION PEER ISOLATION ====='
for file in worker-peer.hba.conf worker-peer.ident.conf; do
 docker cp "deploy/notifications/$file" "$cid:/tmp/mkm-acl/$file"
done
docker exec "$cid" sh -ec '
 while read -r map os role; do
  [ "$map" = mkm_notification_peer ] || continue
  useradd -M -s /usr/sbin/nologin "$os"
 done < /tmp/mkm-acl/worker-peer.ident.conf
 cat /tmp/mkm-acl/worker-peer.ident.conf >> "$PGDATA/pg_ident.conf"
 { cat /tmp/mkm-acl/worker-peer.hba.conf; cat "$PGDATA/pg_hba.conf"; } > "$PGDATA/pg_hba.conf.new"
 cat "$PGDATA/pg_hba.conf.new" > "$PGDATA/pg_hba.conf"
 rm "$PGDATA/pg_hba.conf.new"
'
sql postgres -c 'SELECT pg_reload_conf()'
test "$(sql postgres -Atq -c 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')" = 0
test "$(sql postgres -Atq -c 'SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL')" = 0
notify_roles="$(docker exec "$cid" awk '$1=="mkm_notification_peer"{print $3}' /tmp/mkm-acl/worker-peer.ident.conf)"
for role in $notify_roles; do sql postgres -c "ALTER ROLE $role LOGIN"; done
for role in $notify_roles; do
 test "$(peer "$role" "$role" mikrotik_manager -Atq -c 'SELECT current_user')" = "$role"
 deny peer "$role" "$role" postgres -Atq -c 'SELECT current_user'
 deny peer "$role" mkm_primary_owner mikrotik_manager -Atq -c 'SELECT current_user'
 deny peer "$role" mkm_primary_transport mikrotik_manager -Atq -c 'SELECT current_user'
 for other in $notify_roles; do
  if [[ "$other" != "$role" ]]; then deny peer "$role" "$other" mikrotik_manager -Atq -c 'SELECT current_user'; fi
 done
 deny docker exec -e PGPASSWORD="$password" "$cid" psql -X -w -h 127.0.0.1 -U "$role" -d mikrotik_manager -Atq -c 'SELECT current_user'
done
echo MKM_NOTIFICATION_PEER_ISOLATION_OK
if [[ "${MKM_NOTIFICATION_PROCESS_LAB:-0}" = 1 ]]; then
 source deploy/notifications/run-process-lab.inc.sh
 run_notification_process_lab
 # Seed intentionally committed rows. Do not run the older empty-DB
 # session fixture in this same container; default harness still does it.
 docker rm -f -v "$cid" >/dev/null
 cid=''
 echo MKM_NOTIFICATION_PROCESS_LAB_OK
 exit 0
fi
echo '===== NOTIFICATION PERSISTENCE ACROSS SESSIONS ====='
# Committed fixture in the same isolated database only, independent sessions.
# Avoid docker restart --rm (which destroys the disposable DB).
sql mikrotik_manager < tests/notifications/restartSeed.primary.postgres.sql
test "$(peer mkm_notify_email mkm_notify_email mikrotik_manager -Atq -c "SELECT allowed FROM public.mkm_notify_rate_email('999999')")" = f
test "$(peer mkm_notify_digest mkm_notify_digest mikrotik_manager -Atq -c "SELECT allowed FROM public.mkm_notify_rate_digest('999999')")" = f
test "$(peer mkm_notify_telegram mkm_notify_telegram mikrotik_manager -Atq -c "SELECT allowed FROM public.mkm_notify_rate_telegram('999999')")" = t
sql mikrotik_manager < tests/notifications/restartRecover.primary.postgres.sql
echo MKM_NOTIFICATION_SESSION_RECOVERY_OK

docker rm -f -v "$cid" >/dev/null
cid=''
echo MKM_STAGE_11_DATABASE_SECURITY_OK
