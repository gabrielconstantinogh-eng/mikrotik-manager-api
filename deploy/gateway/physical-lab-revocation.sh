#!/usr/bin/env bash
# Physical proof only. Start WinBox and SSH through Electron before running.
# Never use production. A failed proof leaves the operator disabled.
set -Eeuo pipefail
trap 'echo "GATEWAY_LAB_REVOCATION_ERROR_LINE=$LINENO" >&2' ERR
test "$(id -u)" = 0
test "$#" = 1
test "$1" = LAB-FINAL-3-4-REVOKE-OPERATOR-1
test -t 0
exec 9>/run/lock/mkm-physical-gateway-db.lock
flock -n 9
psql_lab() {
    runuser -u postgres -- env PGOPTIONS='-c lock_timeout=5000 -c statement_timeout=15000' \
        psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
pid_of() { systemctl show "$1" -p MainPID --value; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = mkm_routeros_lab:55432:postgres
test "$(scalar "SELECT max(version) FROM public.schema_migrations")" = 034_retire_equipment_credentials.sql
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.gateway_sessions'::regclass AND conname='gateway_physical_lab_scope' AND convalidated")" = 1
test "$(scalar "SELECT count(*) FROM public.equipments WHERE id=3 AND provisioning_reservation_id=4 AND host='10.10.0.4'")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE actor_id<>1 OR equipment_id<>3 OR reservation_id<>4 OR protocol NOT IN ('ssh','winbox')")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_operators WHERE user_id=1 AND enabled")" = 1
for unit in mkm-lab-api.service mkm-lab-monitor.service mikrotik-api.service mikrotik-monitor.service mikrotik-gateway-broker.service; do
    systemctl is-active --quiet "$unit"
done
broker="$(pid_of mikrotik-gateway-broker.service)"
labapi="$(pid_of mkm-lab-api.service)"
monitor="$(pid_of mkm-lab-monitor.service)"
prod="$(pid_of mikrotik-api.service)"
prodmonitor="$(pid_of mikrotik-monitor.service)"
for pid in "$broker" "$labapi" "$monitor" "$prod" "$prodmonitor"; do test "$pid" -gt 1; done
test "$(stat -Lc '%d:%i' "/proc/$broker/ns/net")" = "$(stat -Lc '%d:%i' /run/netns/mkm-vpn)"
test "$(scalar "SELECT count(*) FROM public.monitoring_settings WHERE equipment_id=3 AND enabled AND status='online' AND last_success_at>clock_timestamp()-interval '120 seconds'")" = 1
# Require both real connected TCP sockets from the broker, not maintenance.
broker_sockets() {
    ip netns exec mkm-vpn ss -H -tanp dst 10.10.0.4 |
        awk -v pid="$broker" 'index($0,"pid="pid",")'
}
sockets="$(broker_sockets)"
for port in 22 8291; do
    printf '%s\n' "$sockets" | awk -v port="$port" \
        '$1=="ESTAB" && $5=="10.10.0.4:"port {n++} END {exit n!=1}'
done
echo GATEWAY_LAB_REVOCATION_PREFLIGHT_OK
# Lock operator first: issue/claim acquire a SHARE lock on this same row.
# Select the exact two open claims and disable authorization atomically.
# A failed preflight transaction does not disable the operator.
trap 'rc=$?; if [ "$rc" != 0 ]; then echo "GATEWAY_LAB_REVOCATION_INCOMPLETE: verify operator state; do not reenable blindly." >&2; fi' EXIT
ids="$(psql_lab -Atq <<'SQL'
BEGIN;
DO $check$
BEGIN
 PERFORM 1 FROM public.gateway_operators WHERE user_id=1 AND enabled FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Operator not enabled'; END IF;
 IF (SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND claimed_at IS NOT NULL)<>2
 OR (SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND claimed_at IS NOT NULL
 AND actor_id=1 AND equipment_id=3 AND reservation_id=4 AND revoked_at IS NULL
 AND protocol='winbox' AND public.mkm_gateway_live(id))<>1
 OR (SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND claimed_at IS NOT NULL
 AND actor_id=1 AND equipment_id=3 AND reservation_id=4 AND revoked_at IS NULL
 AND protocol='ssh' AND public.mkm_gateway_live(id))<>1
 OR EXISTS(SELECT 1 FROM public.gateway_sessions WHERE ended_at IS NULL AND claimed_at IS NULL
 AND ticket_expires_at>clock_timestamp())
 THEN RAISE EXCEPTION 'Open exactly one live WinBox and one live SSH session, no other pending tickets'; END IF;
END $check$;
SELECT string_agg(id::text,',' ORDER BY id) FROM public.gateway_sessions
 WHERE ended_at IS NULL AND claimed_at IS NOT NULL;
UPDATE public.gateway_operators SET enabled=false WHERE user_id=1;
INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('gateway.operator_disabled','user',1,jsonb_build_object('scope','physical_lab_revocation_test','database_actor',session_user));
COMMIT;
SQL
)"
[[ "$ids" =~ ^[1-9][0-9]*,[1-9][0-9]*$ ]]
echo "REVOKED_SESSION_IDS=$ids"
echo GATEWAY_LAB_OPERATOR_DISABLED
done_receipts=0
for i in {1..20}; do
    if [[ "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE id IN ($ids) AND revoked_at IS NOT NULL AND ended_at IS NOT NULL AND ended_at>=revoked_at AND end_reason='revoked' AND ticket_hash IS NULL AND NOT public.mkm_gateway_live(id)")" = 2 ]]; then
        done_receipts=1
        break
    fi
    sleep 1
done
test "$done_receipts" = 1
test "$(scalar "SELECT count(*) FROM public.audit_logs WHERE entity_type='gateway_session' AND entity_id IN ($ids) AND action='gateway.session_revoked'")" = 2
test "$(scalar "SELECT count(*) FROM public.audit_logs WHERE entity_type='gateway_session' AND entity_id IN ($ids) AND action='gateway.session_ended' AND details->>'reason'='revoked'")" = 2
remaining_sockets="$(broker_sockets)"
test -z "$remaining_sockets"
echo GATEWAY_LAB_REVOCATION_RECEIPTS_OK
echo GATEWAY_LAB_REVOCATION_SOCKETS_CLOSED_OK
psql_lab -P pager=off -c "SELECT id,protocol,revoked_at,ended_at,end_reason,round(extract(epoch FROM ended_at-revoked_at)::numeric,3) AS seconds_to_close FROM public.gateway_sessions WHERE id IN ($ids) ORDER BY id"
echo 'No Mint: confirme fechamento do WinBox e fim do SSH. Tente abrir novamente; deve ser recusado.'
echo 'Não feche o SaaS nem faça logout: este teste é de revogação central.'
read -r -p 'Após conferir, digite RESTAURAR para reabilitar somente o operador de laboratório: ' confirmation
test "$confirmation" = RESTAURAR
test "$(pid_of mikrotik-gateway-broker.service)" = "$broker"
test "$(pid_of mkm-lab-api.service)" = "$labapi"
test "$(pid_of mkm-lab-monitor.service)" = "$monitor"
test "$(pid_of mikrotik-api.service)" = "$prod"
test "$(pid_of mikrotik-monitor.service)" = "$prodmonitor"
remaining_sockets="$(broker_sockets)"
test -z "$remaining_sockets"
test "$(scalar "SELECT count(*) FROM public.monitoring_settings WHERE equipment_id=3 AND enabled AND status='online' AND last_success_at>clock_timestamp()-interval '120 seconds'")" = 1
psql_lab -q <<'SQL'
BEGIN;
DO $restore$
BEGIN
 PERFORM 1 FROM public.gateway_operators WHERE user_id=1 AND NOT enabled FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.gateway_sessions WHERE ended_at IS NULL
 AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp()))
 THEN RAISE EXCEPTION 'Operator state changed or outstanding claim'; END IF;
 UPDATE public.gateway_operators SET enabled=true WHERE user_id=1;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('gateway.operator_enabled','user',1,jsonb_build_object('scope','physical_lab_revocation_test','database_actor',session_user));
END $restore$;
COMMIT;
SQL
echo GATEWAY_LAB_OPERATOR_RESTORED_OK
echo GATEWAY_LAB_PRODUCTION_UNCHANGED_OK
echo GATEWAY_LAB_REVOCATION_STAGE_OK
