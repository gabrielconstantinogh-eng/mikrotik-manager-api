#!/usr/bin/env bash
# No host installation. Kernel rehearsal uses private mount and network namespaces.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test ! -e .env
test -z "$(git status --porcelain)"
tmp="$(mktemp -d /tmp/mkm-infra.XXXXXX)"
trap 'rm -rf -- "$tmp"' EXIT
for script in deploy/stable/prepare-primary-identities.sh deploy/wireguard/{hub-up,primary-hub}.sh; do bash -n "$script"; done
node --check deploy/stable/generate-primary-units.js
node --check deploy/stable/generate-primary-env.js
echo '===== GENERATED CONFIGURATION ====='
wg genkey > "$tmp/hub.key"
wg pubkey < "$tmp/hub.key" > "$tmp/hub.pub"
openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 1825 -subj '/CN=MKM disposable CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$tmp/ca.key" -out "$tmp/ca.crt" >/dev/null 2>&1
fp="$(openssl x509 -in "$tmp/ca.crt" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
node deploy/stable/generate-primary-env.js "$tmp/env" "$(cat "$tmp/hub.pub")" "$fp"
node deploy/stable/generate-primary-units.js "$tmp/units"
node - "$tmp" <<'NODE'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.argv[2],units=fs.readdirSync(path.join(root,'units')),env=fs.readdirSync(path.join(root,'env'));
assert.equal(env.length,13);
for(const name of env){
 const file=path.join(root,'env',name),c=fs.readFileSync(file,'utf8');
 assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.match(c,/^MKM_DEPLOYMENT_PROFILE=primary$/m);
 assert.ok(!/^(?:[A-Z_]+_ENABLED)=1$/m.test(c));
 assert.ok(!/10\.10\.0\.|mkm_routeros_lab|DB_PASSWORD=|EQUIPMENT_ENCRYPTION_KEY=/.test(c));
}
for(const name of units){
 const c=fs.readFileSync(path.join(root,'units',name),'utf8');
 assert.ok(name.startsWith('mkm-primary-'));
 assert.ok(!/10\.10\.0\.|\/run\/netns\/mkm-vpn\b|\/opt\/mikrotik-manager\/|\/opt\/mkm-gateway-runtime/.test(c),name);
 for(const m of c.matchAll(/^EnvironmentFile=-?\/etc\/mikrotik-manager\/primary\/services\/([^\n]+)$/gm))assert.ok(env.includes(m[1]),name+': '+m[1]);
 for(const m of c.matchAll(/^Unit=(mkm-primary-[^\n]+)$/gm))assert.ok(units.includes(m[1]),name);
}
assert.ok(units.includes('mkm-primary-decommission.timer'));
assert.ok(units.includes('mkm-primary-gateway-guard@.service'));
assert.ok(units.includes('mkm-primary-runtime.target'));
NODE
echo MKM_PRIMARY_GENERATED_CONFIG_OK
echo '===== SYSTEMD STATIC VERIFICATION ====='
SYSTEMD_UNIT_PATH="$tmp/units:" systemd-analyze verify "$tmp/units/"*.service "$tmp/units/"*.socket "$tmp/units/"*.timer "$tmp/units/"*.target
echo MKM_PRIMARY_SYSTEMD_VERIFY_OK
echo '===== ISOLATED HUB ====='
# Replace /run and the configuration directory only inside a private mount
# namespace. Never use host /run/netns or host keys.
unshare --mount --net --fork --propagation private bash -Eeuo pipefail -c '
 tmp="$1"
 mount -t tmpfs -o mode=0755 tmpfs /run
 mkdir -p /run/lock /run/netns
 mount -t tmpfs -o mode=0755 tmpfs /etc/mikrotik-manager
 install -d -m 0700 /etc/mikrotik-manager/primary/wireguard
 install -m 0600 "$tmp/hub.key" /etc/mikrotik-manager/primary/wireguard/hub.key
 install -m 0600 "$tmp/hub.pub" /etc/mikrotik-manager/primary/wireguard/hub.pub
 bash deploy/wireguard/primary-hub.sh start
 bash deploy/wireguard/primary-hub.sh check
 ip netns exec mkm-primary-vpn nft list table inet mkm_isolation
 if bash deploy/wireguard/primary-hub.sh start; then exit 1; fi
 bash deploy/wireguard/primary-hub.sh stop
 test ! -e /run/netns/mkm-primary-vpn
' bash "$tmp"
echo MKM_PRIMARY_ISOLATED_HUB_OK
echo '===== API REGRESSION ====='
npm test > "$tmp/api-tests.log" 2>&1 || { tail -100 "$tmp/api-tests.log"; exit 1; }
tail -15 "$tmp/api-tests.log"
echo MKM_STAGE_11_INFRASTRUCTURE_REHEARSAL_OK
