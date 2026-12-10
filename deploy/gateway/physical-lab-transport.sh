#!/usr/bin/env bash
# Stage 2: install only the isolated broker and guard for the physical lab.
# No API restart, public route, operator enablement or changes to RouterOS.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "${1:-}" = LAB-FINAL-3-4
test ! -e .env
test -d node_modules/pg
test -x /usr/bin/node
for c in psql runuser systemctl systemd-analyze useradd groupadd getent ip wg flock curl; do
    command -v "$c" >/dev/null
done
exec 9>/run/lock/mkm-physical-gateway-db.lock
flock -n 9
umask 077
runtime=/opt/mikrotik-manager/gateway-runtime
config=/etc/mikrotik-manager/gateway
hba=/etc/postgresql/16/mkm_lab/pg_hba.conf
units=(mikrotik-gateway-guard.socket mikrotik-gateway-guard@.service mikrotik-gateway-broker.socket mikrotik-gateway-broker.service)
psql_lab() {
    runuser -u postgres -- psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 "$@"
}
scalar() { psql_lab -Atq -c "$1"; }
test "$(scalar "SELECT current_database()||':'||current_setting('port')||':'||current_user")" = 'mkm_routeros_lab:55432:postgres'
test "$(scalar 'SHOW hba_file')" = "$hba"
test -f "$hba" && test ! -L "$hba"
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 32
test "$(scalar "SELECT count(*) FROM pg_constraint WHERE conrelid='public.gateway_sessions'::regclass AND conname='gateway_physical_lab_scope' AND convalidated")" = 1
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_sessions")" = 0
test "$(scalar "SELECT count(*) FROM pg_roles WHERE rolname='mkm_gateway_transport' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls")" = 1
test "$(scalar "SELECT public.mkm_gateway_target(3,4,'winbox') IS NOT NULL")" = t
systemctl is-active --quiet mikrotik-wireguard-hub.service
systemctl is-active --quiet mkm-lab-api.service
test "$(systemctl show mkm-lab-api.service -p User --value)" = mkm_lab_api
test "$(systemctl show mkm-lab-api.service -p WorkingDirectory --value)" = /opt/mkm-routeros-lab
test "$(ip netns exec mkm-vpn wg show interfaces)" = mkm-hub
test "$(scalar "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL")" = 0
test ! -e "$runtime" && test ! -L "$runtime"
test ! -e "$config" && test ! -L "$config"
for unit in "${units[@]}"; do
    # Templates have no instance, so systemctl show may refuse their name.
    if systemctl cat "$unit" >/dev/null 2>&1; then
        echo "Unexpected existing systemd unit: $unit" >&2
        exit 1
    fi
    test ! -e "/etc/systemd/system/$unit" && test ! -L "/etc/systemd/system/$unit"
done
test ! -e /run/mkm-gateway-broker.sock && test ! -L /run/mkm-gateway-broker.sock
test ! -e /run/mkm-gateway-guard.sock && test ! -L /run/mkm-gateway-guard.sock
test ! -e /etc/systemd/system/mikrotik-gateway-broker.service.d
test ! -L /etc/systemd/system/mikrotik-gateway-broker.service.d
for name in mkm_gateway_transport mkm_gateway_guard mkm_gateway_frontend; do
    if getent group "$name" >/dev/null || getent passwd "$name" >/dev/null; then
        echo "Unexpected existing Linux identity: $name" >&2
        exit 1
    fi
done
hub="$(ip netns exec mkm-vpn wg show mkm-hub public-key)"
peer="$(scalar "SELECT public_key FROM public.provisioning_reservations WHERE id=4")"
test -n "$hub" && test -n "$peer"
# These are public keys; validate without printing either.
HUB="$hub" PEER="$peer" /usr/bin/node -e '
const {validatePublicKey}=require("./src/modules/provisioning/provisioningValidation");
validatePublicKey(process.env.HUB);validatePublicKey(process.env.PEER);
if(process.env.HUB===process.env.PEER)process.exit(1);
'
backup="$(mktemp -d /root/mkm-gateway-transport-backup.XXXXXX)"
cp -a -- "$hba" "$backup/pg_hba.conf"
echo "LAB_TRANSPORT_BACKUP_DIR=$backup"
hba_changed=0
role_changed=0
units_started=0
tmp=''
rollback() {
    rc=$?
    trap - EXIT
    if [ "$rc" -eq 0 ]; then return; fi
    set +e
    echo GATEWAY_LAB_TRANSPORT_FAILED >&2
    if [ "$units_started" = 1 ]; then
        systemctl stop mikrotik-gateway-broker.socket mikrotik-gateway-broker.service mikrotik-gateway-guard.socket
    fi
    if [ "$role_changed" = 1 ]; then
        psql_lab -q -c 'ALTER ROLE mkm_gateway_transport NOLOGIN'
    fi
    if [ "$hba_changed" = 1 ]; then
        restore="$(mktemp "$hba.restore.XXXXXX")"
        cp -a -- "$backup/pg_hba.conf" "$restore" && mv -T -- "$restore" "$hba"
        psql_lab -Atq -c 'SELECT pg_reload_conf()'
    fi
    if [ -n "$tmp" ]; then rm -f -- "$tmp"; fi
    echo 'New runtime files, unit files and Linux accounts may remain inactive for inspection. Do not rerun blindly.' >&2
    exit "$rc"
}
trap rollback EXIT
groupadd --system mkm_gateway_frontend
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin mkm_gateway_transport
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin mkm_gateway_guard
install -d -m 0755 -o root -g root "$runtime"
# Copy reviewed code/deps only, not .env, .git or secret/config directories.
cp -a --no-preserve=ownership src scripts node_modules package.json package-lock.json "$runtime/"
chown -hR root:root "$runtime"
chmod -R a+rX,go-w "$runtime"
install -d -m 0700 -o root -g root "$config"
printf '%s\n' 'MKM_GATEWAY_RUNTIME_ENABLED=1' 'MKM_GATEWAY_DB_NAME=mkm_routeros_lab' 'MKM_GATEWAY_DB_PORT=55432' > "$config/broker.env"
printf '%s\n' 'MKM_GATEWAY_GUARD_ENABLED=1' "MKM_GATEWAY_HUB_PUBLIC_KEY=$hub" > "$config/guard.env"
chmod 0600 "$config/"*.env
# Use exact new systemd units, no enable at boot. Narrow the broker's
# cgroup IP allowlist to the one physical lab destination.
for unit in "${units[@]}"; do
    install -m 0644 -o root -g root "deploy/gateway/$unit" "/etc/systemd/system/$unit"
done
dropin=/etc/systemd/system/mikrotik-gateway-broker.service.d
test ! -e "$dropin" && test ! -L "$dropin"
install -d -m 0755 "$dropin"
printf '%s\n' '[Service]' 'IPAddressAllow=' 'IPAddressAllow=10.10.0.4/32' > "$dropin/90-physical-lab.conf"
chmod 0644 "$dropin/90-physical-lab.conf"
systemd-analyze verify /etc/systemd/system/mikrotik-gateway-broker.service /etc/systemd/system/mikrotik-gateway-broker.socket /etc/systemd/system/mikrotik-gateway-guard.socket /etc/systemd/system/mikrotik-gateway-guard@.service
# Exact cluster, exact DB/role, local peer only. Prepend before fallback reject.
tmp="$(mktemp "$hba.gateway.XXXXXX")"
cp -a -- "$hba" "$tmp"
{ printf '%s\n' '# MKM physical lab gateway transport' 'local mkm_routeros_lab mkm_gateway_transport peer'; cat "$backup/pg_hba.conf"; } > "$tmp"
mv -T -- "$tmp" "$hba"
tmp=''
hba_changed=1
test "$(scalar 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')" = 0
test "$(scalar 'SELECT pg_reload_conf()')" = t
role_changed=1
psql_lab -q -c 'ALTER ROLE mkm_gateway_transport LOGIN'
for i in {1..20}; do
    if runuser -u mkm_gateway_transport -- psql -XAtqw -h /run/postgresql -p 55432 -d mkm_routeros_lab \
        -v ON_ERROR_STOP=1 -c 'SELECT public.mkm_gateway_start_allowed()' 2>/dev/null | grep -qx t; then
        break
    fi
    sleep .25
done
test "$(runuser -u mkm_gateway_transport -- psql -XAtqw -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 -c "SELECT current_user||':'||public.mkm_gateway_start_allowed()")" = mkm_gateway_transport:true
echo GATEWAY_LAB_TRANSPORT_PEER_AUTH_OK
systemctl daemon-reload
units_started=1
systemctl start mikrotik-gateway-guard.socket mikrotik-gateway-broker.socket
test "$(stat -c '%U:%G:%a' /run/mkm-gateway-guard.sock)" = root:mkm_gateway_transport:660
test "$(stat -c '%U:%G:%a' /run/mkm-gateway-broker.sock)" = root:mkm_gateway_frontend:660
# Guard activated via its actual socket/unit, with the real peer from DB.
runuser -u mkm_gateway_transport -- /usr/bin/node -e '
const {createGuardClient}=require(process.argv[1]+"/src/modules/gateway/gatewayGuardProtocol");
(async()=>{const g=createGuardClient();const host="10.10.0.4";
if(!await g.verifyPeer({host,wgPublicKey:process.argv[2]}))process.exitCode=1;
else if(await g.verifyPeer({host,wgPublicKey:process.argv[3]}))process.exitCode=1;
})().catch(()=>{process.exitCode=1});
' "$runtime" "$peer" "$hub"
echo GATEWAY_LAB_SYSTEMD_GUARD_OK
# Invalid handshake activates broker but must close without a claim.
# Test the exact API identity plus dedicated frontend group without
# changing the account's permanent supplementary group list.
runuser -u mkm_lab_api -g mkm_gateway_frontend -- /usr/bin/node -e '
const net=require("node:net");
const s=net.connect("/run/mkm-gateway-broker.sock");
const timer=setTimeout(()=>{s.destroy();process.exitCode=1;},12000);
s.on("connect",()=>s.write("INVALID\n"));
s.on("data",()=>{process.exitCode=1;s.destroy();});
s.on("error",()=>{process.exitCode=1;});
s.on("close",()=>clearTimeout(timer));
'
systemctl is-active --quiet mikrotik-gateway-broker.service
pid="$(systemctl show mikrotik-gateway-broker.service -p MainPID --value)"
test "$pid" -gt 1
test "$(stat -Lc '%d:%i' "/proc/$pid/ns/net")" = "$(stat -Lc '%d:%i' /run/netns/mkm-vpn)"
awk '/^NoNewPrivs:/ {n=($2==1)} /^Cap(Inh|Prm|Eff|Bnd|Amb):/ {if ($2 !~ /^0+$/) bad=1; c++} END {exit !(n && c==5 && !bad)}' "/proc/$pid/status"
test "$(scalar "SELECT count(*) FROM public.gateway_sessions")" = 0
test "$(scalar "SELECT count(*) FROM public.gateway_operators")" = 0
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:3001/health >/dev/null
echo GATEWAY_LAB_SYSTEMD_BROKER_OK
echo GATEWAY_LAB_TRANSPORT_STAGE_OK
