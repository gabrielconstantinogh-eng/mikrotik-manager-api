#!/usr/bin/env bash
# Rehearse schema/data upgrade only; never connect to a host database.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1
test "$1" = /root/mkm-backups/etapa11-20261210-203733
test ! -e .env
backup="$1"
(cd "$backup" && sha256sum -c SHA256SUMS)
cid=''
cleanup() {
    if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker image inspect postgres:16 >/dev/null
cid="$(docker run --rm -d --network none --pull never \
    -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
    -e POSTGRES_DB=mkm_upgrade_test postgres:16)"
ready=0
for i in {1..60}; do
    if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d mkm_upgrade_test >/dev/null 2>&1; then ready=1; break; fi
    sleep 1
done
test "$ready" = 1
sql() { docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U postgres -d mkm_upgrade_test "$@"; }
scalar() { sql -Atq -c "$1"; }
# No production role passwords or ACLs are imported. This is a data/schema
# rehearsal, not an application-role or full disaster recovery test.
docker exec -i "$cid" pg_restore -U postgres -d mkm_upgrade_test --exit-on-error --no-owner --no-acl < "$backup/mikrotik_manager.dump"
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 8
test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 008_monitoring_storage_optimization.sql
test "$(scalar "SELECT count(*) FROM public.users WHERE username='Gabriel' AND is_active")" = 1
test "$(scalar 'SELECT count(*) FROM public.equipments')" = 2
test "$(scalar 'SELECT count(*) FROM public.equipments WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL')" = 2
echo MKM_UPGRADE_RESTORE_008_OK
monitor_digest() {
    scalar "SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(equipment_id,username,encode(password_ciphertext,'hex'),encode(password_nonce,'hex'),encode(password_auth_tag,'hex')) ORDER BY equipment_id)::text,'[]'),'UTF8')),'hex') FROM public.monitoring_settings"
}
before="$(monitor_digest)"
count=0
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
    base="${migration##*/}"
    [[ "$base" > '008_zzzz' && "$base" < '035_' ]] || continue
    echo "Applying $base"
    sql -q < "$migration" >/dev/null
    count=$((count+1))
done
test "$count" = 26
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 34
test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 034_retire_equipment_credentials.sql
test "$(scalar 'SELECT count(*) FROM public.equipments')" = 2
test "$(scalar "SELECT count(*) FROM public.users WHERE username='Gabriel' AND is_active")" = 1
test "$(scalar 'SELECT count(*) FROM public.equipments WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL')" = 0
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.equipments'::regclass AND conname='equipments_no_administrative_password' AND convalidated")" = 1
test "$(monitor_digest)" = "$before"
unset before
echo MKM_UPGRADE_MIGRATIONS_009_034_OK
echo MKM_UPGRADE_MONITOR_SECRETS_UNCHANGED_OK
echo MKM_UPGRADE_INVENTORY_RETIRED_OK
docker rm -f -v "$cid" >/dev/null
cid=''
echo MKM_UPGRADE_DISPOSABLE_REMOVED_OK
echo MKM_STAGE_11_REHEARSAL_OK
