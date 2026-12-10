#!/usr/bin/env bash
# Disposable integration test. Never uses .env, a host DB, a published
# port, the existing lab, or a mounted PostgreSQL data directory.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test ! -e .env || { echo 'Refusing worktree containing .env' >&2; exit 1; }
image="${MKM_GATEWAY_TEST_PG_IMAGE:-postgres:16}"
cid=''
cleanup() {
    if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cid="$(docker run --rm -d --network none \
    -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
    -e POSTGRES_DB=mkm_gateway_test "$image")"
ready=0
for ((i=0;i<60;i++)); do
    if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d mkm_gateway_test >/dev/null 2>&1; then
        ready=1
        break
    fi
    sleep 1
done
if [[ "$ready" != 1 ]]; then
    docker logs "$cid" >&2
    exit 1
fi
psql_test() {
    docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U postgres -d mkm_gateway_test "$@"
}
echo '===== MIGRATIONS 001-034 (DISPOSABLE) ====='
count=0
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
    base="${migration##*/}"
    if [[ "$base" > '034_zzzz' ]]; then continue; fi
    if [[ "$base" == '034_retire_equipment_credentials.sql' ]]; then
        psql_test < tests/gateway/legacy-credentials-before.postgres.sql >/dev/null
    fi
    if ! psql_test < "$migration" > /dev/null; then
        echo "Migration failed: $base" >&2
        exit 1
    fi
    count=$((count+1))
done
[[ "$count" == 34 ]]
[[ "$(psql_test -Atc 'SELECT count(*) FROM public.schema_migrations')" == 34 ]]
echo 'MIGRATIONS_001_034_OK'
psql_test < tests/gateway/legacy-credentials-after.postgres.sql
echo '===== GATEWAY AUTHORIZATION ====='
psql_test < tests/gateway/authorization.postgres.sql
