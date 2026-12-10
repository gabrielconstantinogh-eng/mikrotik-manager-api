#!/usr/bin/env bash
# Physical lab: upgrade 032->033, retain the existing WinBox scope until
# the new API is healthy, then permit only SSH/WinBox for equipment 3.
set -Eeuo pipefail
trap 'echo "GATEWAY_LAB_SSH_ERROR_LINE=$LINENO" >&2' ERR
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1
test "$1" = LAB-FINAL-3-4-SSH
test ! -e .env
test -d node_modules/@fastify/websocket
test -d node_modules/argon2
exec 9>/run/lock/mkm-physical-gateway-db.lock
flock -n 9
umask 077
lab=mkm-lab-api.service
old=/opt/mkm-gateway-lab-api
release=/opt/mkm-gateway-lab-api-033
dropin=/etc/systemd/system/mkm-lab-api.service.d/90-administrative-gateway-lab.conf
flags=/etc/mikrotik-manager/gateway/lab-api.env
migration=migrations/033_gateway_ssh_host_pin.sql
psql_lab() {
    runuser -u postgres -- env PGOPTIONS='-c lock_timeout=5000 -c statement_timeout=30000' \
        psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = mkm_routeros_lab:55432:postgres
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 32
test "$(scalar "SELECT max(version) FROM public.schema_migrations")" = 032_gateway_revocation_recovery.sql
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.gateway_sessions'::regclass AND conname='gateway_physical_lab_scope' AND convalidated")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE equipment_id<>3 OR reservation_id<>4 OR protocol<>'winbox'")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp())")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_operators o JOIN public.users u ON u.id=o.user_id WHERE o.user_id=1 AND o.enabled AND u.is_active")" = 1
test "$(scalar "SELECT coalesce((public.mkm_gateway_target(3,4,'ssh')->>'sshFingerprint') ~ '^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$',false)")" = t
for unit in "$lab" mikrotik-api.service mikrotik-gateway-broker.service mikrotik-gateway-broker.socket mikrotik-gateway-guard.socket; do
    systemctl is-active --quiet "$unit"
done
test "$(systemctl show "$lab" -p User --value)" = mkm_lab_api
test "$(systemctl show "$lab" -p WorkingDirectory --value)" = /opt/mkm-routeros-lab
test "$(stat -c '%U:%G:%a' "$dropin")" = root:root:644
test ! -L "$dropin"
cmp -s "$dropin" <(printf '%s\n' '[Service]' 'ExecStart=' "ExecStart=/usr/bin/node $old/src/app.js" "EnvironmentFile=$flags" 'SupplementaryGroups=mkm_gateway_frontend')
test ! -L "$flags"
test "$(stat -c '%U:%G:%a' "$flags")" = root:root:600
cmp -s "$flags" <(printf '%s\n' 'MKM_ADMIN_GATEWAY_ENABLED=1' 'MKM_GATEWAY_STREAM_ENABLED=1' 'MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED=0')
test ! -e "$release"
test ! -L "$release"
prod_pid="$(systemctl show mikrotik-api.service -p MainPID --value)"
broker_pid="$(systemctl show mikrotik-gateway-broker.service -p MainPID --value)"
oldpid="$(systemctl show "$lab" -p MainPID --value)"
test "$prod_pid" -gt 1
test "$broker_pid" -gt 1
test "$oldpid" -gt 1
verify_process() {
    python3 -I - "$1" "$2" <<'PY'
import pathlib,sys
pid,source=sys.argv[1:]
base=pathlib.Path('/proc')/pid
env=dict(x.split(b'=',1) for x in (base/'environ').read_bytes().split(b'\0') if b'=' in x)
expected={b'DB_NAME':b'mkm_routeros_lab',b'DB_PORT':b'55432',b'DB_USER':b'mkm_lab_api',
          b'PORT':b'3001',b'HOST':b'127.0.0.1',b'PROVISIONING_ENABLED':b'1',
          b'MKM_ADMIN_GATEWAY_ENABLED':b'1',b'MKM_GATEWAY_STREAM_ENABLED':b'1',
          b'MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED':b'0'}
if any(env.get(k)!=v for k,v in expected.items()):
    sys.exit('GATEWAY_LAB_API_ENV_MISMATCH')
args=(base/'cmdline').read_bytes().split(b'\0')
if len(args)<3 or args[1].decode()!=source or (base/'cwd').resolve()!=pathlib.Path('/opt/mkm-routeros-lab'):
    sys.exit('GATEWAY_LAB_API_ENTRYPOINT_MISMATCH')
PY
}
verify_process "$oldpid" "$old/src/app.js"
health() {
    curl --noproxy '*' --fail --silent --show-error --max-time 5 http://127.0.0.1:3001/health |
        python3 -I -c 'import json,sys; x=json.load(sys.stdin);sys.exit(0 if x.get("status")=="online" and x.get("database")=="connected" else 1)'
}
wait_health() {
    for i in {1..30}; do if health 2>/dev/null; then return 0; fi; sleep .5; done
    return 1
}
health
# Compare the host key actually offered over the isolated network with
# the preexisting enrollment pin. No user authentication or key regeneration.
pin="$(scalar "SELECT public.mkm_gateway_target(3,4,'ssh')->>'sshFingerprint'")"
actual="$(ip netns exec mkm-vpn /usr/bin/ssh-keyscan -T 5 -t rsa 10.10.0.4 2>/dev/null | /usr/bin/ssh-keygen -E sha256 -lf - | awk '{print $2}')"
test "$actual" = "$pin"
echo GATEWAY_LAB_SSH_HOST_PIN_OK
backup="$(mktemp -d /root/mkm-gateway-lab-ssh-backup.XXXXXX)"
cp -a "$dropin" "$backup/dropin.conf"
runuser -u postgres -- pg_dump -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -Fc > "$backup/mkm_routeros_lab.dump"
test -s "$backup/mkm_routeros_lab.dump"
pg_restore --list "$backup/mkm_routeros_lab.dump" > "$backup/restore-list.txt"
sha256sum "$backup/mkm_routeros_lab.dump" > "$backup/SHA256SUMS"
echo "LAB_SSH_BACKUP_DIR=$backup"
echo GATEWAY_LAB_SSH_BACKUP_OK
changed=0
rollback() {
    rc=$?
    trap - EXIT
    if [ "$rc" = 0 ]; then return; fi
    set +e
    echo GATEWAY_LAB_SSH_STAGE_FAILED >&2
    if [ "$changed" = 1 ]; then
        install -m 0644 -o root -g root "$backup/dropin.conf" "$dropin"
        systemctl daemon-reload
        systemctl restart "$lab"
        wait_health && echo GATEWAY_LAB_SSH_PREVIOUS_API_RESTORED
    fi
    echo 'Migration 033 may remain applied (backward compatible); SSH scope is widened only at the final commit. Do not rerun blindly.' >&2
    exit "$rc"
}
trap rollback EXIT
install -d -m 0755 -o root -g root "$release"
cp -a --no-preserve=ownership src node_modules package.json package-lock.json "$release/"
chown -hR root:root "$release"
chmod -R a+rX,go-w "$release"
(cd / && runuser -u mkm_lab_api -- /usr/bin/node -e '
const root=process.argv[1];
for(const name of ["@fastify/websocket","ws","argon2","pg","fastify"])require(require.resolve(name,{paths:[root]}));
require(root+"/src/modules/gateway/gatewayService.js");
' "$release")
changed=1
systemctl stop "$lab"
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp())")" = 0
psql_lab -q < "$migration"
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 33
test "$(scalar "SELECT has_function_privilege('mkm_lab_api','public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea)','EXECUTE') AND NOT has_function_privilege('mkm_lab_api','public.mkm_gateway_claim(bigint,bigint,bytea)','EXECUTE')")" = t
echo GATEWAY_LAB_MIGRATION_033_OK
sed "s|$old/src/app.js|$release/src/app.js|" "$backup/dropin.conf" > "$dropin"
systemd-analyze verify /etc/systemd/system/mkm-lab-api.service
systemctl daemon-reload
systemctl start "$lab"
wait_health
pid="$(systemctl show "$lab" -p MainPID --value)"
test "$pid" -gt 1
verify_process "$pid" "$release/src/app.js"
gid="$(getent group mkm_gateway_frontend | cut -d: -f3)"
awk -v gid="$gid" '/^Groups:/ {for(i=2;i<=NF;i++)if($i==gid)ok=1} END{exit !ok}' "/proc/$pid/status"
test "$(stat -Lc '%d:%i' "/proc/$pid/root/run/mkm-gateway-broker.sock")" = "$(stat -Lc '%d:%i' /run/mkm-gateway-broker.sock)"
for protocol in winbox ssh; do
    test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' \
      -H 'Content-Type: application/json' -d "{\"equipmentId\":\"3\",\"protocol\":\"$protocol\"}" \
      http://127.0.0.1:3001/gateway/tickets)" = 401
done
test "$(systemctl show mikrotik-api.service -p MainPID --value)" = "$prod_pid"
test "$(systemctl show mikrotik-gateway-broker.service -p MainPID --value)" = "$broker_pid"
echo GATEWAY_LAB_SSH_API_OK
# Final transaction: no broadening of equipment/operator scope.
# Lock issuance while verifying no outstanding sessions and changing CHECK.
psql_lab -q <<'SQL'
BEGIN;
LOCK TABLE public.gateway_sessions IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
 IF EXISTS(SELECT 1 FROM public.gateway_sessions WHERE ended_at IS NULL
 AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp()))
 OR public.mkm_gateway_target(3,4,'ssh') IS NULL THEN
 RAISE EXCEPTION 'Unexpected gateway state'; END IF;
END $check$;
ALTER TABLE public.gateway_sessions DROP CONSTRAINT gateway_physical_lab_scope;
ALTER TABLE public.gateway_sessions ADD CONSTRAINT gateway_physical_lab_scope
 CHECK(equipment_id=3 AND reservation_id=4 AND protocol IN ('winbox','ssh'));
COMMIT;
SQL
echo GATEWAY_LAB_SSH_SCOPE_OK
echo GATEWAY_LAB_SSH_STAGE_OK
