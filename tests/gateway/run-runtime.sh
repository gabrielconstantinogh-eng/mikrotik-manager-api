#!/usr/bin/env bash
# Root-only disposable integration lab; no active service/unit/namespace changes.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
for cmd in docker unshare nsenter setpriv mount ip wg nft ss psql python3 timeout openssl sysctl nginx; do
    command -v "$cmd" >/dev/null || { echo "Missing lab dependency: $cmd" >&2; exit 1; }
done
test -x /usr/bin/node
test -d node_modules/pg
lab="$(mktemp -d /tmp/mkm-gateway-runtime.XXXXXX)"
cid=''
cleanup() {
    rc=$?
    trap - EXIT
    if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null 2>&1 || true; fi
    rm -rf -- "$lab"
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
chmod 0755 "$lab"
mkdir "$lab/db" "$lab/runtime"
chmod 0755 "$lab/db" "$lab/runtime"
# Only copy reviewed code/dependencies; never copy .env, keys or host configs.
cp -a src scripts node_modules package.json "$lab/runtime/"
chmod -R a+rX,go-w "$lab/runtime"
cp tests/gateway/runtime-fixture.postgres.sql "$lab/fixture.sql"
# The parent regression runner uses umask 077 for private logs. The
# unprivileged frontend must still traverse/read these nonsecret files.
install -d -m 0755 "$lab/runtime/tests" "$lab/runtime/tests/gateway"
install -m 0644 tests/gateway/runtime-wss.js "$lab/runtime/tests/gateway/runtime-wss.js"
cp tests/gateway/runtime-wss.nginx.conf "$lab/wss.nginx.conf"
cp deploy/wireguard/isolation.nft "$lab/isolation.nft"
cat > "$lab/hba.conf" <<'HBA'
local all postgres peer map=mkm_lab
local mkm_gateway_test mkm_gateway_transport peer map=mkm_lab
local mkm_gateway_test mkm_gateway_lab_api peer map=mkm_lab
local all all reject
HBA
cat > "$lab/ident.conf" <<'IDENT'
mkm_lab postgres postgres
mkm_lab root postgres
mkm_lab nobody mkm_gateway_transport
mkm_lab daemon mkm_gateway_lab_api
IDENT
chmod 0644 "$lab/hba.conf" "$lab/ident.conf"
image="${MKM_GATEWAY_TEST_PG_IMAGE:-postgres:16}"
cid="$(docker run --rm -d --network none \
    -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" -e POSTGRES_DB=mkm_gateway_test \
    -v "$lab/db:/var/run/postgresql" \
    -v "$lab/hba.conf:/lab-hba.conf:ro" -v "$lab/ident.conf:/lab-ident.conf:ro" \
    "$image" -c listen_addresses='' -c hba_file=/lab-hba.conf -c ident_file=/lab-ident.conf)"
ready=0
for ((i=0;i<60;i++)); do
    if docker exec -u postgres "$cid" pg_isready -h /var/run/postgresql -U postgres -d mkm_gateway_test >/dev/null 2>&1 \
        && docker exec -u postgres "$cid" psql -XAtq -U postgres -d mkm_gateway_test -c 'SELECT 1' 2>/dev/null | grep -qx 1; then
        # Do not race the entrypoint's temporary initialization server.
        if docker exec "$cid" sh -c 'test "$(cat /proc/1/comm)" = postgres'; then ready=1; break; fi
    fi
    sleep 1
done
if [[ "$ready" != 1 ]]; then docker logs "$cid" >&2; exit 1; fi
count=0
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
    [[ "$(basename "$migration")" > '034_zzzz' ]] && continue
    docker exec -u postgres -i "$cid" psql -X -v ON_ERROR_STOP=1 -U postgres -d mkm_gateway_test < "$migration" >/dev/null
    count=$((count+1))
done
test "$count" = 34
echo GATEWAY_RUNTIME_MIGRATIONS_OK
timeout --kill-after=10s 150s unshare --mount --net --propagation private -- \
    python3 -I tests/gateway/runtime-lab.py "$lab"
echo GATEWAY_RUNTIME_LAB_OK
