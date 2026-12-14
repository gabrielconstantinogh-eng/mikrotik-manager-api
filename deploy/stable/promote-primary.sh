#!/usr/bin/env bash
# Promote only the primary API/monitor/retention. Lab is not modified.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1 && test "$1" = PROMOVER-PRINCIPAL-008-034
test ! -e .env
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/feature/stable-environment)"
test "$(git rev-parse origin/main)" = 24049faf611301d078d71af2f10d0d617b5c0fb1
git diff --exit-code origin/main -- src migrations package.json package-lock.json
exec 9>/run/lock/mkm-primary-promotion.lock
flock -n 9
prod=/opt/mikrotik-manager/api
release=/opt/mkm-primary-api-034
test ! -e "$release" && test ! -L "$release"
test "$(git -C "$prod" rev-parse --short=7 HEAD)" = 2d2fc92
test -z "$(git -C "$prod" status --porcelain)"
units=(mikrotik-api.service mikrotik-monitor.service mikrotik-retention.service)
lab=(mkm-lab-api.service mkm-lab-monitor.service mikrotik-gateway-broker.service)
snapshot() {
    for unit in "${lab[@]}"; do
        systemctl is-active --quiet "$unit"
        systemctl show "$unit" -p MainPID --value
    done
}
before_lab="$(snapshot)"
for unit in "${units[@]}"; do
    test "$(systemctl show "$unit" -p WorkingDirectory --value)" = "$prod"
    test "$(systemctl show "$unit" -p User --value)" = mikrotik-api
    test ! -e "/etc/systemd/system/$unit.d/95-stable-primary.conf"
done
systemctl is-active --quiet mikrotik-api.service
systemctl is-active --quiet mikrotik-monitor.service
systemctl is-active --quiet mikrotik-retention.timer
sql() { runuser -u postgres -- psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"; }
scalar() { sql -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')")" = mikrotik_manager:5432
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 8
test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 008_monitoring_storage_optimization.sql
test "$(scalar "SELECT count(*) FROM public.users WHERE id=1 AND username='Gabriel' AND is_active")" = 1
test "$(scalar "SELECT string_agg(id::text||':'||host,',' ORDER BY id) FROM public.equipments")" = '1:10.10.0.2,3:192.168.2.1'
(cd /root/mkm-backups/etapa11-20261210-203733 && sha256sum -c SHA256SUMS)
# Prepare a root-owned release with no secrets. Existing .env remains in
# the original working directory, read by dotenv as before.
install -d -m 0755 "$release"
cp -a src package.json package-lock.json node_modules "$release/"
chown -hR root:root "$release"
chmod -R a+rX,go-w "$release"
(cd "$prod" && runuser -u mikrotik-api -- /usr/bin/node - "$release" <<'NODE'
const root=process.argv[2];
const argon=require(root+'/node_modules/argon2');
require(root+'/node_modules/dotenv').config({quiet:true});
(async()=>{
 if(process.env.DB_NAME!=='mikrotik_manager'||process.env.DB_PORT!=='5432'||process.env.DB_USER!=='mikrotik_manager'||process.env.PORT!=='3000'||process.env.HOST!=='127.0.0.1') throw Error('environment mismatch');
 if(!await argon.verify(await argon.hash('disposable-self-test'),'disposable-self-test')) throw Error('argon2');
 console.log('MKM_PRIMARY_RUNTIME_PREFLIGHT_OK');
})().catch(e=>{console.error(e.message);process.exitCode=1});
NODE
)
backup="$(mktemp -d /root/mkm-backups/etapa11-primary-cutover.XXXXXX)"
echo "CUTOVER_BACKUP=$backup"
# After stopping writers, any failure leaves primary stopped if a schema
# change might have committed. Never automatically restore old secrets.
stopped=0
finished=0
trap 'rc=$?; if [[ "$rc" != 0 && "$stopped" = 1 && "$finished" = 0 ]]; then systemctl stop mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service || true; echo "PRIMARY_CUTOVER_INTERRUPTED: inspect $backup; do not restart old code or rerun blindly" >&2; fi' EXIT
stopped=1
systemctl stop mikrotik-retention.timer mikrotik-retention.service mikrotik-api.service mikrotik-monitor.service
runuser -u postgres -- pg_dump -w -h /run/postgresql -p 5432 -Fc mikrotik_manager > "$backup/mikrotik_manager.dump"
pg_restore --list "$backup/mikrotik_manager.dump" > "$backup/restore-list.txt"
cp -a "$prod/.env" "$backup/primary.env"
(cd "$backup" && sha256sum mikrotik_manager.dump restore-list.txt primary.env > SHA256SUMS && sha256sum -c SHA256SUMS)
echo MKM_PRIMARY_CUTOVER_BACKUP_OK
# All migrations have their own BEGIN/COMMIT; do not nest them.
# Use actual object owner, not a superuser, on the explicit primary DB.
for migration in migrations/[0-9][0-9][0-9]_*.sql; do
    base="${migration##*/}"
    [[ "$base" > '008_zzzz' && "$base" < '035_' ]] || continue
    echo "Applying $base"
    { printf '%s\n' 'SET ROLE mikrotik_manager;' 'SET search_path TO public,pg_catalog;'; cat "$migration"; } | sql -q >/dev/null
done
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 34
test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 034_retire_equipment_credentials.sql
test "$(scalar 'SELECT count(*) FROM public.gateway_operators')" = 0
test "$(scalar 'SELECT count(*) FROM public.provisioning_address_pool')" = 0
test "$(scalar 'SELECT count(*) FROM public.equipments WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL')" = 0
echo MKM_PRIMARY_MIGRATIONS_OK
for unit in "${units[@]}"; do
    case "$unit" in
        mikrotik-api.service) entry=app;;
        mikrotik-monitor.service) entry=monitor;;
        mikrotik-retention.service) entry=retention;;
    esac
    dir="/etc/systemd/system/$unit.d"
    install -d -m 0755 "$dir"
    printf '%s\n' '[Service]' 'ExecStart=' "ExecStart=/usr/bin/node $release/src/$entry.js" 'Environment=PROVISIONING_ENABLED=0 MKM_ADMIN_GATEWAY_ENABLED=0 MKM_GATEWAY_STREAM_ENABLED=0 MKM_BOOTSTRAP_ENABLED=0 MKM_DECOMMISSION_ENABLED=0' > "$dir/95-stable-primary.conf"
    chmod 0644 "$dir/95-stable-primary.conf"
done
systemctl daemon-reload
systemctl start mikrotik-api.service mikrotik-monitor.service
ready=0
for i in {1..30}; do
    if curl --noproxy '*' -fsS --max-time 3 http://127.0.0.1:3000/health 2>/dev/null | python3 -c 'import json,sys; x=json.load(sys.stdin);sys.exit(0 if x.get("status")=="online" and x.get("database")=="connected" else 1)' 2>/dev/null; then ready=1; break; fi
    sleep 1
done
test "$ready" = 1
systemctl is-active --quiet mikrotik-monitor.service
test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/equipments)" = 401
test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3000/gateway/tickets)" = 404
systemctl start mikrotik-retention.timer
test "$(snapshot)" = "$before_lab"
finished=1
echo MKM_PRIMARY_API_HEALTH_OK
echo MKM_PRIMARY_LAB_PIDS_UNCHANGED_OK
echo MKM_STAGE_11_PRIMARY_CUTOVER_OK
