#!/usr/bin/env bash
# Lab-only upgrade: keep runtime 033 intact except for inventory modules.
set -Eeuo pipefail
trap 'echo "GATEWAY_LAB_CREDENTIALS_ERROR_LINE=$LINENO" >&2' ERR
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1
test "$1" = LAB-FINAL-3-4-RETIRE-CREDENTIALS
test ! -e .env
umask 077
exec 9>/run/lock/mkm-physical-gateway-db.lock
flock -n 9
lab=mkm-lab-api.service
old=/opt/mkm-gateway-lab-api-033
release=/opt/mkm-gateway-lab-api-034
dropin=/etc/systemd/system/mkm-lab-api.service.d/90-administrative-gateway-lab.conf
flags=/etc/mikrotik-manager/gateway/lab-api.env
migration=migrations/034_retire_equipment_credentials.sql
psql_lab() {
    runuser -u postgres -- env PGOPTIONS='-c lock_timeout=5000 -c statement_timeout=60000' \
        psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
pid_of() { systemctl show "$1" -p MainPID --value; }
pending() {
    scalar "SELECT count(*) FROM public.gateway_sessions WHERE ended_at IS NULL AND (claimed_at IS NOT NULL OR ticket_expires_at>clock_timestamp())"
}
monitor_ok() {
    scalar "SELECT count(*) FROM public.monitoring_settings m JOIN public.equipments e ON e.id=m.equipment_id WHERE e.id=3 AND e.provisioning_reservation_id=4 AND e.host='10.10.0.4' AND m.enabled AND m.username='mkm-monitor' AND m.password_ciphertext IS NOT NULL AND m.status='online' AND m.last_success_at>clock_timestamp()-interval '120 seconds'"
}
# Internal digest only, never printed or persisted. Status/timestamps are
# intentionally excluded because the independent monitor continues running.
monitor_digest() {
    scalar "SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(equipment_id,enabled,rest_port,username,encode(password_ciphertext,'hex'),encode(password_nonce,'hex'),encode(password_auth_tag,'hex')) ORDER BY equipment_id)::text,'[]'),'UTF8')),'hex') FROM public.monitoring_settings"
}
health() {
    curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:3001/health |
        python3 -I -c 'import json,sys; x=json.load(sys.stdin);sys.exit(0 if x.get("status")=="online" and x.get("database")=="connected" else 1)'
}
wait_health() {
    for i in {1..30}; do if health 2>/dev/null; then return 0; fi; sleep .5; done
    return 1
}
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
if any(env.get(k)!=v for k,v in expected.items()) or env.get(b'MKM_GATEWAY_SSH_PASSWORD_PROVISIONING_ENABLED')==b'1':
    sys.exit('GATEWAY_LAB_API_ENV_MISMATCH')
args=(base/'cmdline').read_bytes().split(b'\0')
if len(args)<3 or args[1].decode()!=source or (base/'cwd').resolve()!=pathlib.Path('/opt/mkm-routeros-lab'):
    sys.exit('GATEWAY_LAB_API_ENTRYPOINT_MISMATCH')
PY
}
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = mkm_routeros_lab:55432:postgres
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 33
test "$(scalar "SELECT max(version) FROM public.schema_migrations")" = 033_gateway_ssh_host_pin.sql
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.gateway_sessions'::regclass AND conname='gateway_physical_lab_scope' AND convalidated")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_sessions WHERE equipment_id<>3 OR reservation_id<>4 OR protocol NOT IN ('winbox','ssh')")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_operators WHERE user_id=1 AND enabled")" = 1
test "$(pending)" = 0
test "$(scalar "SELECT count(*) FROM public.provisioning_adoptions WHERE committed_at IS NULL AND cancelled_at IS NULL")" = 0
test "$(monitor_ok)" = 1
for unit in "$lab" mkm-lab-monitor.service mikrotik-api.service mikrotik-monitor.service mikrotik-gateway-broker.service mikrotik-gateway-broker.socket mikrotik-gateway-guard.socket; do
    systemctl is-active --quiet "$unit"
done
test "$(systemctl show "$lab" -p User --value)" = mkm_lab_api
test "$(systemctl show "$lab" -p WorkingDirectory --value)" = /opt/mkm-routeros-lab
test ! -L "$dropin"
test "$(stat -c '%U:%G:%a' "$dropin")" = root:root:644
cmp -s "$dropin" <(printf '%s\n' '[Service]' 'ExecStart=' "ExecStart=/usr/bin/node $old/src/app.js" "EnvironmentFile=$flags" 'SupplementaryGroups=mkm_gateway_frontend')
test ! -L "$flags"
test "$(stat -c '%U:%G:%a' "$flags")" = root:root:600
cmp -s "$flags" <(printf '%s\n' 'MKM_ADMIN_GATEWAY_ENABLED=1' 'MKM_GATEWAY_STREAM_ENABLED=1' 'MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED=0')
test -d "$old"
test ! -L "$old"
test "$(stat -c '%U:%G' "$old")" = root:root
test ! -e "$old/.env"
test ! -L "$old/.env"
test ! -e "$release"
test ! -L "$release"
oldpid="$(pid_of "$lab")"
prod_pid="$(pid_of mikrotik-api.service)"
prod_monitor_pid="$(pid_of mikrotik-monitor.service)"
monitor_pid="$(pid_of mkm-lab-monitor.service)"
broker_pid="$(pid_of mikrotik-gateway-broker.service)"
for pid in "$oldpid" "$prod_pid" "$prod_monitor_pid" "$monitor_pid" "$broker_pid"; do test "$pid" -gt 1; done
verify_process "$oldpid" "$old/src/app.js"
health
echo GATEWAY_LAB_CREDENTIALS_PREFLIGHT_OK
echo "LEGACY_ROWS_BEFORE=$(scalar "SELECT count(*) FROM public.equipments WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL")"
echo "LEGACY_MONITOR_ROWS_REQUIRING_REVIEW=$(scalar "SELECT count(*) FROM public.monitoring_settings m JOIN public.equipments e ON e.id=m.equipment_id WHERE e.provisioning_reservation_id IS NULL AND m.password_ciphertext IS NOT NULL")"
backup="$(mktemp -d /root/mkm-gateway-lab-credentials-backup.XXXXXX)"
cp -a "$dropin" "$backup/dropin.conf"
echo "LAB_CREDENTIALS_BACKUP_DIR=$backup"
changed=0
rollback() {
    rc=$?
    trap - EXIT
    if [ "$rc" = 0 ]; then return; fi
    set +e
    echo GATEWAY_LAB_CREDENTIALS_STAGE_FAILED >&2
    if [ "$changed" = 1 ]; then
        # If migration committed, do not reactivate the retired endpoint
        # by restoring the old API. Preserve the new release for diagnosis.
        version="$(scalar "SELECT max(version) FROM public.schema_migrations")"
        if [ "$version" = 033_gateway_ssh_host_pin.sql ]; then
            install -m 0644 -o root -g root "$backup/dropin.conf" "$dropin"
            systemctl daemon-reload
            systemctl restart "$lab"
            wait_health && echo GATEWAY_LAB_PREVIOUS_API_RESTORED
        else
            echo 'Migration may be committed; keep the new release/drop-in for inspection. Do not restore passwords or rerun blindly.' >&2
        fi
    fi
    exit "$rc"
}
trap rollback EXIT
# Copy only the previously deployed release plus two reviewed source files.
install -d -m 0755 -o root -g root "$release"
cp -a --no-preserve=ownership "$old/src" "$old/node_modules" "$old/package.json" "$old/package-lock.json" "$release/"
for module in equipmentService.js equipmentRoutes.js; do
    install -m 0644 -o root -g root "src/modules/equipments/$module" "$release/src/modules/equipments/$module"
    /usr/bin/node --check "$release/src/modules/equipments/$module"
done
chown -hR root:root "$release"
chmod -R a+rX,go-w "$release"
(cd / && runuser -u mkm_lab_api -- /usr/bin/node -e '
const root=process.argv[1];
const service=require(root+"/src/modules/equipments/equipmentService.js");
if("getEquipmentCredentials" in service)process.exit(1);
require(root+"/src/modules/equipments/equipmentRoutes.js");
' "$release")
changed=1
systemctl stop "$lab"
test "$(pending)" = 0
test "$(monitor_ok)" = 1
runuser -u postgres -- pg_dump -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -Fc > "$backup/mkm_routeros_lab.dump"
test -s "$backup/mkm_routeros_lab.dump"
pg_restore --list "$backup/mkm_routeros_lab.dump" > "$backup/restore-list.txt"
(cd "$backup" && sha256sum mkm_routeros_lab.dump > SHA256SUMS && sha256sum -c SHA256SUMS)
echo GATEWAY_LAB_CREDENTIALS_BACKUP_OK
before="$(monitor_digest)"
# Install new entrypoint before migration so a committed migration never
# intentionally returns to the old credential-serving API.
sed "s|$old/src/app.js|$release/src/app.js|" "$backup/dropin.conf" > "$dropin"
systemd-analyze verify /etc/systemd/system/mkm-lab-api.service
systemctl daemon-reload
psql_lab -q < "$migration"
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 34
test "$(scalar "SELECT count(*) FROM public.equipments WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL")" = 0
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.equipments'::regclass AND conname='equipments_no_administrative_password' AND convalidated")" = 1
test "$(scalar "SELECT count(*) FROM public.audit_logs WHERE action='equipment.legacy_credentials_retired'")" = 1
test "$(monitor_digest)" = "$before"
unset before
echo GATEWAY_LAB_MIGRATION_034_OK
echo GATEWAY_LAB_MONITOR_CREDENTIALS_UNCHANGED_OK
systemctl start "$lab"
wait_health
pid="$(pid_of "$lab")"
test "$pid" -gt 1
verify_process "$pid" "$release/src/app.js"
gid="$(getent group mkm_gateway_frontend | cut -d: -f3)"
awk -v gid="$gid" '/^Groups:/ {for(i=2;i<=NF;i++)if($i==gid)ok=1} END{exit !ok}' "/proc/$pid/status"
test "$(stat -Lc '%d:%i' "/proc/$pid/root/run/mkm-gateway-broker.sock")" = "$(stat -Lc '%d:%i' /run/mkm-gateway-broker.sock)"
test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/equipments/3/credentials)" = 401
for protocol in winbox ssh; do
    test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' \
        -H 'Content-Type: application/json' -d "{\"equipmentId\":\"3\",\"protocol\":\"$protocol\"}" \
        http://127.0.0.1:3001/gateway/tickets)" = 401
done
echo GATEWAY_LAB_CREDENTIALS_API_OK
# Observe a genuinely new successful collection, not only cached status.
anchor="$(scalar "SELECT clock_timestamp()")"
fresh=0
for i in {1..30}; do
    if [[ "$(scalar "SELECT count(*) FROM public.monitoring_settings WHERE equipment_id=3 AND enabled AND status='online' AND last_success_at>'$anchor'::timestamptz")" = 1 ]]; then fresh=1; break; fi
    sleep 2
done
test "$fresh" = 1
test "$(pid_of mkm-lab-monitor.service)" = "$monitor_pid"
test "$(pid_of mikrotik-api.service)" = "$prod_pid"
test "$(pid_of mikrotik-monitor.service)" = "$prod_monitor_pid"
test "$(pid_of mikrotik-gateway-broker.service)" = "$broker_pid"
echo GATEWAY_LAB_MONITOR_FRESH_COLLECTION_OK
echo GATEWAY_LAB_PRODUCTION_UNCHANGED_OK
echo GATEWAY_LAB_CREDENTIALS_STAGE_OK
