#!/usr/bin/env bash
# Disposable validation only. No host DB, network namespace or service changes.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test -z "$(git status --porcelain)"
unset MKM_DEPLOYMENT_PROFILE
echo '===== REGRESSAO UNITARIA ====='
node --test tests/stable/*.test.js tests/bootstrap/*.test.js tests/wireguard/*.test.js tests/provisioning/provisioning.test.js
bash -n deploy/wireguard/hub-up.sh
echo MKM_STABLE_UNIT_OK
echo '===== MIGRATION 035 DESCARTAVEL ====='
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
sql postgres -c 'CREATE DATABASE mkm_routeros_lab' >/dev/null
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
    base="${migration##*/}"
    [[ "$base" < '035_' ]] || continue
    sql mikrotik_manager -q < "$migration" >/dev/null
done
sql postgres -c 'DROP DATABASE mkm_routeros_lab' >/dev/null
sql postgres -c 'CREATE DATABASE mkm_routeros_lab TEMPLATE mikrotik_manager' >/dev/null
for db in mikrotik_manager mkm_routeros_lab; do
    sql "$db" -q < migrations/035_primary_provisioning_range.sql >/dev/null
    test "$(sql "$db" -Atq -c 'SELECT count(*) FROM public.schema_migrations')" = 35
    test "$(sql "$db" -Atq -c 'SELECT count(*) FROM public.provisioning_address_pool')" = 0
    if [[ "$db" = mikrotik_manager ]]; then good=10.11.0; bad=10.10.0; else good=10.10.0; bad=10.11.0; fi
    sql "$db" -q <<SQL
BEGIN;
INSERT INTO public.provisioning_address_pool(address) VALUES ('$good.4/32'),('$good.254/32');
DO \$test\$
DECLARE candidate inet;
BEGIN
 FOREACH candidate IN ARRAY ARRAY['$bad.4/32'::inet,'$good.3/32'::inet,'$good.255/32'::inet,'$good.4/24'::inet,'::1/128'::inet] LOOP
  BEGIN
   INSERT INTO public.provisioning_address_pool(address) VALUES(candidate);
   RAISE EXCEPTION 'Invalid address accepted: %',candidate;
  EXCEPTION WHEN check_violation THEN NULL;
  END;
 END LOOP;
END \$test\$;
ROLLBACK;
SQL
    echo "MKM_RANGE_OK $db"
done
# Test nft syntax inside a disposable network namespace, not on host firewall.
unshare --net -- nft -c -f deploy/wireguard/isolation-primary.nft
echo MKM_STABLE_NFT_SYNTAX_OK
docker rm -f -v "$cid" >/dev/null
cid=''
echo MKM_STAGE_11_BOOTSTRAP_REGRESSION_OK
