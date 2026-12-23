#!/usr/bin/env bash
# Physical Brevo QA: fixed read-only primary source and disposable target.
set +x
set -Eeuo pipefail
umask 077
test "${1:-}" = LAB-MIKROTIK-4-PHYSICAL
max_real=4
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$(pwd -P)" = /opt/mkm-etapa12-regression.Z0GNfM
test ! -e .env
test "$(git branch --show-current)" = feature/stage-12-notifications
exec 9>/run/lock/mkm-email-live-lab.lock
flock -n 9
# Serialize with existing physical Telegram exercise as well.
exec 8>/run/lock/mkm-telegram-physical-lab.lock
flock -n 8
test -z "$(git status --porcelain)"
docker image inspect postgres:16 >/dev/null
cid=''
socket_dir="$(mktemp -d /tmp/mkm-email-socket.XXXXXX)"
chmod 0700 "$socket_dir"
mkdir "$socket_dir/pg"
chmod 0777 "$socket_dir/pg"
cleanup(){ if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null || true; fi; rm -rf -- "$socket_dir"; }
trap cleanup EXIT
trap 'echo "Teste interrompido: reconecte o cabo se necessario."; exit 130' INT
trap 'echo "Teste interrompido: reconecte o cabo se necessario."; exit 143' TERM
password="$(openssl rand -hex 24)"
cid="$(docker run --rm -d --network none --pull never -v "$socket_dir/pg:/var/run/postgresql" -e POSTGRES_PASSWORD="$password" postgres:16)"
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


echo '===== EMAIL SCHEDULE AND OUTBOX ====='
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/044_email_digest_schedule.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/digestSchedule.primary.postgres.sql
{ printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat migrations/045_email_delivery_outbox.sql; } | sql mikrotik_manager
sql mikrotik_manager < tests/notifications/emailDelivery.primary.postgres.sql

echo "===== TESTE REAL BREVO (MAXIMO $max_real MENSAGENS) ====="
read -rsp 'Chave API do Brevo: ' BREVO_API_KEY </dev/tty
echo
read -rp 'Remetente verificado no Brevo: ' BREVO_SENDER </dev/tty
read -rp 'Seu email destinatario de teste: ' BREVO_RECIPIENT </dev/tty
read -rp "Confirma envio de ate $max_real emails para seu endereco? Digite SIM: " confirm </dev/tty
test "$confirm" = SIM
export BREVO_API_KEY BREVO_SENDER BREVO_RECIPIENT
export MKM_EMAIL_LAB_SOCKET="$socket_dir/pg"
export MKM_EMAIL_LAB_PASSWORD="$password"
node deploy/stable/email-physical-live-lab.js
unset BREVO_API_KEY BREVO_SENDER BREVO_RECIPIENT MKM_EMAIL_LAB_PASSWORD
echo MKM_EMAIL_PHYSICAL_LAB_OK
