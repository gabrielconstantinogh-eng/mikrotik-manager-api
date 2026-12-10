#!/usr/bin/env bash
# Observe desktop logout and quit without changing database state.
set -Eeuo pipefail
trap 'echo "GATEWAY_LAB_DESKTOP_CHECK_ERROR_LINE=$LINENO" >&2' ERR
test "$(id -u)" = 0
test "$#" = 1
test "$1" = LAB-FINAL-3-4-DESKTOP-CLOSURE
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
broker_sockets() {
    ip netns exec mkm-vpn ss -H -tanp dst 10.10.0.4 |
        awk -v pid="$broker" 'index($0,"pid="pid",")'
}
capture_pair() {
    local sockets
    sockets="$(broker_sockets)" || return 1
    for port in 22 8291; do
        printf '%s\n' "$sockets" | awk -v port="$port" \
            '$1=="ESTAB" && $5=="10.10.0.4:"port {n++} END {exit n!=1}' || return 1
    done
    scalar "WITH active AS (
      SELECT * FROM public.gateway_sessions WHERE claimed_at IS NOT NULL AND ended_at IS NULL
    ) SELECT string_agg(id::text,',' ORDER BY id)||':'||min(auth_session_id)::text
    FROM active HAVING count(*)=2 AND count(DISTINCT auth_session_id)=1
      AND count(DISTINCT protocol)=2 AND bool_and(actor_id=1 AND equipment_id=3
      AND reservation_id=4 AND protocol IN ('winbox','ssh') AND public.mkm_gateway_live(id))"
}
check_closed() {
    local ids="$1" remaining ready=0
    for i in {1..20}; do
        if [[ "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE id IN ($ids) AND ended_at IS NOT NULL AND ticket_hash IS NULL AND end_reason IN ('closed','revoked') AND NOT public.mkm_gateway_live(id)")" = 2 ]]; then ready=1; break; fi
        sleep 1
    done
    test "$ready" = 1
    test "$(scalar "SELECT count(*) FROM public.audit_logs WHERE entity_type='gateway_session' AND entity_id IN ($ids) AND action='gateway.session_ended'")" = 2
    remaining="$(broker_sockets)"
    test -z "$remaining"
    test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE claimed_at IS NOT NULL AND ended_at IS NULL")" = 0
    psql_lab -P pager=off -c "SELECT id,protocol,auth_session_id,claimed_at,revoked_at,ended_at,end_reason FROM public.gateway_sessions WHERE id IN ($ids) ORDER BY id"
}
pair="$(capture_pair)"
[[ "$pair" =~ ^[1-9][0-9]*,[1-9][0-9]*:[1-9][0-9]*$ ]]
ids="${pair%:*}"
sid="${pair##*:}"
echo "LOGOUT_SESSION_IDS=$ids"
read -r -p 'No Mint, faça logout do MKM com WinBox e SSH abertos. Confirme fechamento. Digite LOGOUT: ' answer
test "$answer" = LOGOUT
check_closed "$ids"
test "$(scalar "SELECT count(*) FROM public.user_sessions WHERE id=$sid AND user_id=1 AND revoked_at IS NOT NULL")" = 1
echo GATEWAY_LAB_DESKTOP_LOGOUT_OK
read -r -p 'No Mint, entre novamente, abra WinBox e SSH e autentique. Digite ABERTO: ' answer
test "$answer" = ABERTO
pair="$(capture_pair)"
[[ "$pair" =~ ^[1-9][0-9]*,[1-9][0-9]*:[1-9][0-9]*$ ]]
test "${pair##*:}" != "$sid"
ids="${pair%:*}"
echo "QUIT_SESSION_IDS=$ids"
read -r -p 'Feche a janela principal do MKM (sem logout e sem fechar primeiro as conexões). Confirme fechamento. Digite FECHADO: ' answer
test "$answer" = FECHADO
check_closed "$ids"
test "$(pid_of mikrotik-gateway-broker.service)" = "$broker"
test "$(pid_of mkm-lab-api.service)" = "$labapi"
test "$(pid_of mkm-lab-monitor.service)" = "$monitor"
test "$(pid_of mikrotik-api.service)" = "$prod"
test "$(pid_of mikrotik-monitor.service)" = "$prodmonitor"
test "$(scalar "SELECT count(*) FROM public.monitoring_settings WHERE equipment_id=3 AND enabled AND status='online' AND last_success_at>clock_timestamp()-interval '120 seconds'")" = 1
echo GATEWAY_LAB_DESKTOP_QUIT_OK
echo GATEWAY_LAB_DESKTOP_CLOSURE_STAGE_OK
