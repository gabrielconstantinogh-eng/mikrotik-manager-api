#!/usr/bin/env bash
# Physical lab stage 3. Explicit operator ID 1, LAB-FINAL only.
# Keep old lab runtime and .env; never modify production or Nginx.
set -Eeuo pipefail
trap 'echo "GATEWAY_LAB_API_ERROR_LINE=$LINENO" >&2' ERR
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
if [ "$#" -ne 2 ] || [ "${1:-}" != LAB-FINAL-3-4 ] || [ "${2:-}" != OPERATOR-1 ]; then
    echo 'Usage: physical-lab-api.sh LAB-FINAL-3-4 OPERATOR-1' >&2
    exit 1
fi
test ! -e .env
test -d node_modules/@fastify/websocket
test -d node_modules/argon2
for cmd in psql runuser systemctl systemd-analyze curl python3 flock; do
    command -v "$cmd" >/dev/null
done
exec 9>/run/lock/mkm-physical-gateway-db.lock
flock -n 9
umask 077
lab=mkm-lab-api.service
old=/opt/mkm-routeros-lab
release=/opt/mkm-gateway-lab-api
dropdir=/etc/systemd/system/mkm-lab-api.service.d
dropin="$dropdir/90-administrative-gateway-lab.conf"
flags=/etc/mikrotik-manager/gateway/lab-api.env
psql_lab() {
    runuser -u postgres -- env PGOPTIONS='-c lock_timeout=5000 -c statement_timeout=15000' \
        psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = mkm_routeros_lab:55432:postgres
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 32
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.gateway_sessions'::regclass AND conname='gateway_physical_lab_scope' AND convalidated")" = 1
test "$(scalar "SELECT public.mkm_gateway_target(3,4,'winbox') IS NOT NULL")" = t
test "$(scalar "SELECT count(*) FROM public.gateway_sessions")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 0
test "$(scalar "SELECT count(*) FROM public.users WHERE is_active AND id=1")" = 1
test "$(scalar "SELECT count(*) FROM public.users WHERE is_active")" = 1
test "$(scalar "SELECT public.mkm_gateway_start_allowed()")" = t
test "$(scalar "SELECT has_function_privilege('mkm_lab_api','public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea)','EXECUTE') AND NOT has_function_privilege('mkm_lab_api','public.mkm_gateway_claim(bigint,bigint,bytea)','EXECUTE')")" = t
for unit in mikrotik-gateway-broker.service mikrotik-gateway-broker.socket mikrotik-gateway-guard.socket "$lab" mikrotik-api.service; do
    systemctl is-active --quiet "$unit"
done
test "$(stat -c '%U:%G:%a' /run/mkm-gateway-broker.sock)" = root:mkm_gateway_frontend:660
test "$(systemctl show "$lab" -p User --value)" = mkm_lab_api
test "$(systemctl show "$lab" -p Group --value)" = mkm_lab_api
test "$(systemctl show "$lab" -p WorkingDirectory --value)" = "$old"
test "$(systemctl show "$lab" -p FragmentPath --value)" = /etc/systemd/system/mkm-lab-api.service
test "$(systemctl show mikrotik-api.service -p WorkingDirectory --value)" = /opt/mikrotik-manager/api
test -f "$old/.env"
test ! -L "$old/.env"
test ! -e "$release"
test ! -L "$release"
test ! -e "$dropin"
test ! -L "$dropin"
test ! -e "$flags"
test ! -L "$flags"
test ! -L "$dropdir"
if [ -e "$dropdir" ]; then
    test -d "$dropdir"
    test "$(stat -c '%u' "$dropdir")" = 0
    test -z "$(find "$dropdir" -maxdepth 0 -perm /022 -print)"
fi
test "$(stat -c '%U:%G:%a' /etc/mikrotik-manager/gateway)" = root:root:700
oldpid="$(systemctl show "$lab" -p MainPID --value)"
prod_pid="$(systemctl show mikrotik-api.service -p MainPID --value)"
test "$oldpid" -gt 1
test "$prod_pid" -gt 1
# Read only the expected runtime settings; never print /proc environment,
# process arguments, JWT or database credentials. Refuse unexpected launch.
verify_process() {
    python3 -I - "$1" "$2" "$3" <<'PY'
import pathlib, sys
pid, source, enabled = sys.argv[1:]
base = pathlib.Path('/proc') / pid
env = dict(x.split(b'=',1) for x in (base/'environ').read_bytes().split(b'\0') if b'=' in x)
expected = {b'DB_NAME':b'mkm_routeros_lab', b'DB_PORT':b'55432',
            b'DB_USER':b'mkm_lab_api', b'PORT':b'3001', b'HOST':b'127.0.0.1',
            b'PROVISIONING_ENABLED':b'1'}
if enabled=='1':
    expected.update({b'MKM_ADMIN_GATEWAY_ENABLED':b'1',b'MKM_GATEWAY_STREAM_ENABLED':b'1',
                     b'MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED':b'0'})
if any(env.get(k)!=v for k,v in expected.items()):
    sys.exit('GATEWAY_LAB_API_ENV_MISMATCH')
if enabled=='0' and any(env.get(k)==b'1' for k in (b'MKM_ADMIN_GATEWAY_ENABLED',b'MKM_GATEWAY_STREAM_ENABLED')):
    sys.exit('GATEWAY_LAB_API_ALREADY_ENABLED')
args=(base/'cmdline').read_bytes().split(b'\0')
cwd=(base/'cwd').resolve()
# Node may change argv[0] to node-MainThread, but the script argument
# must still resolve to the exact expected source.
if len(args)<3 or (pathlib.Path(args[1].decode()) if args[1].startswith(b'/') else cwd/pathlib.Path(args[1].decode())).resolve()!=pathlib.Path(source).resolve():
    sys.exit('GATEWAY_LAB_API_ENTRYPOINT_MISMATCH')
if cwd!=pathlib.Path('/opt/mkm-routeros-lab'):
    sys.exit('GATEWAY_LAB_API_CWD_MISMATCH')
PY
}
verify_process "$oldpid" "$old/src/app.js" 0
health() {
    curl --noproxy '*' --fail --silent --show-error --max-time 5 http://127.0.0.1:3001/health |
      python3 -I -c 'import json,sys; x=json.load(sys.stdin);sys.exit(0 if x.get("status")=="online" and x.get("database")=="connected" else 1)'
}
health
backup="$(mktemp -d /root/mkm-gateway-lab-api-backup.XXXXXX)"
cp -a /etc/systemd/system/mkm-lab-api.service "$backup/"
echo "LAB_API_BACKUP_DIR=$backup"
installed=0
restart_attempted=0
rollback() {
    rc=$?
    trap - EXIT
    if [ "$rc" = 0 ]; then return; fi
    set +e
    echo GATEWAY_LAB_API_STAGE_FAILED >&2
    if [ "$installed" = 1 ]; then
        rm -f -- "$dropin" "$flags"
        systemctl daemon-reload
        if [ "$restart_attempted" = 1 ]; then
            systemctl restart "$lab"
            health && echo GATEWAY_LAB_API_PREVIOUS_RESTORED
        fi
    fi
    echo 'Staged release may remain for inspection. Do not rerun blindly.' >&2
    exit "$rc"
}
trap rollback EXIT
install -d -m 0755 -o root -g root "$release"
cp -a --no-preserve=ownership src node_modules package.json package-lock.json "$release/"
chown -hR root:root "$release"
chmod -R a+rX,go-w "$release"
# Probe actual module loading as the API account, with neutral cwd.
(cd / && runuser -u mkm_lab_api -- /usr/bin/node -e '
const root=process.argv[1];
for(const name of ["@fastify/websocket","ws","argon2","pg","fastify"]){
    require(require.resolve(name,{paths:[root]}));
}
' "$release")
echo GATEWAY_LAB_API_RELEASE_OK
if [ ! -d "$dropdir" ]; then install -d -m 0755 "$dropdir"; fi
installed=1
printf '%s\n' 'MKM_ADMIN_GATEWAY_ENABLED=1' 'MKM_GATEWAY_STREAM_ENABLED=1' 'MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED=0' > "$flags"
chmod 0600 "$flags"
cat > "$dropin" <<'UNIT'
[Service]
ExecStart=
ExecStart=/usr/bin/node /opt/mkm-gateway-lab-api/src/app.js
EnvironmentFile=/etc/mikrotik-manager/gateway/lab-api.env
SupplementaryGroups=mkm_gateway_frontend
UNIT
chmod 0644 "$dropin"
systemd-analyze verify /etc/systemd/system/mkm-lab-api.service
systemctl daemon-reload
restart_attempted=1
systemctl restart "$lab"
ready=0
for i in {1..30}; do
    if health 2>/dev/null; then ready=1; break; fi
    sleep .5
done
test "$ready" = 1
newpid="$(systemctl show "$lab" -p MainPID --value)"
test "$newpid" -gt 1
test "$newpid" != "$oldpid"
verify_process "$newpid" "$release/src/app.js" 1
groupid="$(getent group mkm_gateway_frontend | cut -d: -f3)"
awk -v gid="$groupid" '/^Groups:/ {for (i=2;i<=NF;i++) if ($i==gid) ok=1} END {exit !ok}' "/proc/$newpid/status"
test "$(stat -Lc '%d:%i' "/proc/$newpid/root/run/mkm-gateway-broker.sock")" = "$(stat -Lc '%d:%i' /run/mkm-gateway-broker.sock)"
echo GATEWAY_LAB_API_FRONTEND_GROUP_OK
# With no authorized operators, verify only denied unauthenticated requests.
# Never mint a JWT, request real credentials or echo request/response bodies.
test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' \
    -H 'Content-Type: application/json' -d '{"equipmentId":"3","protocol":"winbox"}' \
    http://127.0.0.1:3001/gateway/tickets)" = 401
test "$(curl --noproxy '*' --http1.1 -sS --max-time 5 -o /dev/null -w '%{http_code}' \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
    -H 'Sec-WebSocket-Protocol: mkm-gateway-v1' -H 'Authorization: Bearer e30.e30.invalid' \
    -H 'X-MKM-Gateway-Ticket: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' \
    http://127.0.0.1:3001/gateway/stream)" = 401
echo GATEWAY_LAB_API_ROUTES_OK
test "$(systemctl show mikrotik-api.service -p MainPID --value)" = "$prod_pid"
systemctl is-active --quiet mikrotik-gateway-broker.service
test "$(scalar 'SELECT count(*) FROM public.gateway_sessions')" = 0
echo GATEWAY_LAB_PRODUCTION_UNCHANGED_OK
# Explicit CLI acknowledgement; database constraint still limits all sessions
# to equipment 3/reservation 4/WinBox. No credentials are issued here.
psql_lab -q <<'SQL'
BEGIN;
LOCK TABLE public.gateway_operators IN SHARE ROW EXCLUSIVE MODE;
DO $enable$
BEGIN
 IF EXISTS(SELECT 1 FROM public.gateway_operators) OR
    NOT EXISTS(SELECT 1 FROM public.users WHERE id=1 AND is_active)
 THEN RAISE EXCEPTION 'Unexpected operator state'; END IF;
 INSERT INTO public.gateway_operators(user_id,enabled) VALUES(1,true);
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('gateway.operator_enabled','user',1,jsonb_build_object('scope','physical_lab','database_actor',session_user));
END $enable$;
COMMIT;
SQL
# No fallible deployment steps after successful authorization commit.
echo GATEWAY_LAB_OPERATOR_1_ENABLED
echo GATEWAY_LAB_API_STAGE_OK
