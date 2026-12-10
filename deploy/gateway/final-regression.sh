#!/usr/bin/env bash
# Final 10.7 regression. No active service changes, no migration on physical lab.
set -Eeuo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1 || test "$#" = 3
test "$1" = LAB-FINAL-3-4-REGRESSION
resume=''
if [[ "$#" = 3 ]]; then
    test "$2" = --resume-runtime
    resume="$3"
    [[ "$resume" =~ ^/tmp/mkm-gateway-final\.[A-Za-z0-9]+$ ]]
    test -d "$resume"
    test ! -L "$resume"
    test "$(stat -c '%u:%a' "$resume")" = 0:700
    # Resume only the specific verified 10.7 run. No source, dependencies,
    # migrations or previously executed unit/SQL tests may have changed.
    previous=3de5c92c7a49c40d0fd366c6fa29556178ddc123
    git merge-base --is-ancestor "$previous" HEAD
    changed="$(git diff --name-only "$previous" HEAD)"
    while IFS= read -r path; do
        case "$path" in
            tests/gateway/run-runtime.sh|tests/gateway/runtime-lab.py|deploy/gateway/final-regression.sh|docs/fechamento-etapa-10.md) ;;
            *) echo "Cannot reuse prior regression: $path changed" >&2; exit 1 ;;
        esac
    done <<< "$changed"
    for log in api-tests.log postgres.log; do
        test -f "$resume/$log"
        test ! -L "$resume/$log"
        test "$(stat -c '%u:%a' "$resume/$log")" = 0:600
    done
    for summary in 'tests 524' 'pass 516' 'fail 0' 'cancelled 0' 'skipped 8'; do
        grep -Fqx "ℹ $summary" "$resume/api-tests.log"
    done
    for marker in MIGRATIONS_001_034_OK GATEWAY_LEGACY_CREDENTIALS_RETIRED_OK GATEWAY_AUTHORIZATION_POSTGRES_OK GATEWAY_LIFECYCLE_FENCE_OK GATEWAY_REVOCATION_RECOVERY_OK; do
        grep -Fqx "$marker" "$resume/postgres.log"
    done
fi
test ! -e .env
test -d node_modules
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/feature/administrative-gateway)"
test -z "$(git status --porcelain)"
git diff --check origin/main...HEAD
git diff --check
git diff --cached --check
umask 077
logs="$(mktemp -d /tmp/mkm-gateway-final.XXXXXX)"
echo "REGRESSION_HEAD=$(git rev-parse HEAD)"
echo "REGRESSION_LOG_DIR=$logs"
trap 'echo "GATEWAY_FINAL_FAILED_LINE=$LINENO (logs: $logs)" >&2' ERR
psql_lab() {
    runuser -u postgres -- env PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=5000 -c statement_timeout=15000' \
        psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = mkm_routeros_lab:55432:postgres
test "$(scalar "SELECT max(version) FROM public.schema_migrations")" = 034_retire_equipment_credentials.sql
units=(mikrotik-api.service mikrotik-monitor.service mkm-lab-api.service mkm-lab-monitor.service mikrotik-gateway-broker.service)
snapshot() {
    for unit in "${units[@]}"; do
        systemctl is-active --quiet "$unit" || return 1
        pid="$(systemctl show "$unit" -p MainPID --value)" || return 1
        test "$pid" -gt 1 || return 1
        printf '%s=%s\n' "$unit" "$pid"
    done
}
before="$(snapshot)"
monitor_ok() {
    scalar "SELECT count(*) FROM public.monitoring_settings m JOIN public.equipments e ON e.id=m.equipment_id WHERE e.id=3 AND e.provisioning_reservation_id=4 AND e.host='10.10.0.4' AND m.enabled AND m.username='mkm-monitor' AND m.status='online' AND m.last_success_at>clock_timestamp()-interval '120 seconds'"
}
test "$(monitor_ok)" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp())")" = 0
echo GATEWAY_FINAL_PHYSICAL_PREFLIGHT_OK
if [[ -n "$resume" ]]; then
    echo "GATEWAY_FINAL_REUSED_HEAD=$previous"
    echo "GATEWAY_FINAL_REUSED_LOG_DIR=$resume"
    echo GATEWAY_FINAL_NODE_POSTGRES_PREVIOUSLY_APPROVED_OK
    tail -12 "$resume/api-tests.log"
    grep -E '^MIGRATIONS_001_034_OK$|^GATEWAY_.*_OK$' "$resume/postgres.log"
else
    # Explicitly select unit test files, never run interactive physical probes.
    mapfile -d '' tests < <(find tests -type f \( -name '*.test.js' -o -name '*.test.mjs' -o -name '*.test.cjs' \) -print0 | sort -z)
    test "${#tests[@]}" -gt 0
    echo "API_TEST_FILES=${#tests[@]}"
    node --test "${tests[@]}" > "$logs/api-tests.log" 2>&1 || { tail -80 "$logs/api-tests.log"; exit 1; }
    tail -12 "$logs/api-tests.log"
    echo GATEWAY_FINAL_API_TESTS_OK
    # Postgres runner already passed on migration 034; the final run repeats
    # the complete migration/authorization fixture once, on a disposable DB.
    bash tests/gateway/run-postgres.sh > "$logs/postgres.log" 2>&1 || { tail -80 "$logs/postgres.log"; exit 1; }
    grep -E '^MIGRATIONS_001_034_OK$|^GATEWAY_.*_OK$' "$logs/postgres.log"
fi
# Full Linux/WireGuard/kernel/real WSS disposable lab, never the active hub.
bash tests/gateway/run-runtime.sh > "$logs/runtime.log" 2>&1 || { tail -80 "$logs/runtime.log"; exit 1; }
grep -E '^GATEWAY_.*_OK$' "$logs/runtime.log"
# Read-only receipts from actual physical tests.
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE id IN (11,12) AND actor_id=1 AND equipment_id=3 AND reservation_id=4 AND claimed_at IS NOT NULL AND revoked_at IS NOT NULL AND ended_at>=revoked_at AND end_reason='revoked' AND ticket_hash IS NULL")" = 2
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE id IN (15,16,17,18) AND actor_id=1 AND equipment_id=3 AND reservation_id=4 AND claimed_at IS NOT NULL AND ended_at IS NOT NULL AND end_reason='closed' AND ticket_hash IS NULL")" = 4
test "$(scalar "SELECT count(*) FROM public.gateway_sessions g JOIN public.user_sessions s ON s.id=g.auth_session_id AND s.user_id=g.actor_id WHERE g.id=19 AND g.actor_id=1 AND g.equipment_id=3 AND g.reservation_id=4 AND g.protocol='ssh' AND g.claimed_at IS NOT NULL AND g.ended_at IS NOT NULL AND g.end_reason IN ('closed','revoked') AND g.ticket_hash IS NULL AND s.revoked_at IS NOT NULL")" = 1
test "$(scalar "SELECT count(DISTINCT entity_id) FROM public.audit_logs WHERE entity_type='gateway_session' AND action='gateway.session_ended' AND entity_id IN (11,12,15,16,17,18,19)")" = 7
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp())")" = 0
test "$(scalar "SELECT count(*) FROM public.equipments WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL")" = 0
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.equipments'::regclass AND conname='equipments_no_administrative_password' AND convalidated")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_operators WHERE user_id=1 AND enabled")" = 1
psql_lab -P pager=off -c "SELECT id,protocol,claimed_at,ended_at,end_reason FROM public.gateway_sessions WHERE id IN (11,12,15,16,17,18,19) ORDER BY id"
echo GATEWAY_FINAL_PHYSICAL_RECEIPTS_OK
echo GATEWAY_FINAL_NEGATIVE_PIN_RECEIPT_OK
test "$(monitor_ok)" = 1
test "$(snapshot)" = "$before"
git diff --check
test -z "$(git status --porcelain)"
echo GATEWAY_FINAL_SERVICES_UNCHANGED_OK
echo GATEWAY_FINAL_API_STAGE_OK
