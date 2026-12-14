#!/usr/bin/env bash
# Isolated gateway regression. No host database or running services.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test -z "$(git status --porcelain)"
unset MKM_DEPLOYMENT_PROFILE
echo '===== GATEWAY UNIT ====='
node --test tests/stable/*.test.js tests/gateway/*.test.js
node --check scripts/administrative-gateway.js
node --check scripts/administrative-gateway-guard.js
echo MKM_GATEWAY_PROFILE_UNIT_OK
docker image inspect postgres:16 >/dev/null
cid=''
cleanup(){ if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null; fi; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cid="$(docker run --rm -d --network none --pull never -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" postgres:16)"
ready=0
for i in {1..60}; do
 if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then ready=1; break; fi
 sleep 1
done
test "$ready" = 1
sql(){ local db="$1"; shift; docker exec -i "$cid" psql -X -U postgres -v ON_ERROR_STOP=1 -d "$db" "$@"; }
sql postgres -c 'CREATE DATABASE mikrotik_manager' >/dev/null
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
 base="${migration##*/}"
 [[ "$base" < '035_' ]] || continue
 sql mikrotik_manager -q < "$migration" >/dev/null
done
sql postgres -c 'CREATE DATABASE mkm_routeros_lab TEMPLATE mikrotik_manager' >/dev/null
for db in mikrotik_manager mkm_routeros_lab; do
 for migration in migrations/035_primary_provisioning_range.sql migrations/036_gateway_recovery_profile.sql; do
  sql "$db" -q < "$migration" >/dev/null
 done
 test "$(sql "$db" -Atq -c 'SELECT count(*) FROM public.schema_migrations')" = 36
 echo "===== GATEWAY SQL $db ====="
 if [[ "$db" = mikrotik_manager ]]; then
  # Same fixture and assertions, with the primary range and identity.
  sed -e 's/10\.10\.0\./10.11.0./g' -e 's/mkm_gateway_transport/mkm_primary_transport/g' tests/gateway/authorization.postgres.sql | sql "$db"
 else
  sql "$db" < tests/gateway/authorization.postgres.sql
 fi
 echo "MKM_GATEWAY_PROFILE_SQL_OK $db"
done
docker rm -f -v "$cid" >/dev/null
cid=''
echo MKM_STAGE_11_GATEWAY_REGRESSION_OK
