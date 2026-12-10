#!/usr/bin/env bash
# First installation only. No database, network, firewall or systemd changes.
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1 && test "$1" = PREPARE-PRIMARY-IDENTITIES
test ! -e .env
test -z "$(git status --porcelain)"
exec 9>/run/lock/mkm-primary-identities.lock
flock -n 9
base=/etc/mikrotik-manager
root="$base/primary"
state=/var/lib/mikrotik-manager
for cmd in useradd groupadd getent openssl wg runuser install stat flock; do command -v "$cmd" >/dev/null; done
trusted_dir(){
 local d="$1"
 while :; do
  test -d "$d" && test ! -L "$d"
  test "$(stat -c %u "$d")" = 0
  local mode; mode="$(stat -c %a "$d")"
  (( (8#$mode & 022) == 0 ))
  [[ "$d" = / ]] && break
  d="$(dirname "$d")"
 done
}
trusted_dir /etc
trusted_dir /var/lib
if [[ -e "$base" || -L "$base" ]]; then trusted_dir "$base"; fi
if [[ -e "$state" || -L "$state" ]]; then trusted_dir "$state"; fi
for d in "$root" "$state/primary"; do test ! -e "$d" && test ! -L "$d"; done
accounts=()
while read -r map os role extra; do
 [[ "$map" = mkm_primary_peer ]] || continue
 test -z "$extra"
 [[ "$role" =~ ^mkm_primary_[a-z_]+$ ]]
 if [[ "$os" = root ]]; then test "$role" = mkm_primary_enrollment; continue; fi
 test "$os" = "$role"
 accounts+=("$os")
done < deploy/stable/primary-peer.ident.conf
test "${#accounts[@]}" = 10
accounts+=(mkm_primary_gateway_guard)
for account in "${accounts[@]}" mkm_primary_gateway_frontend mkm_primary_monitor_frontend; do
 if getent passwd "$account" >/dev/null || getent group "$account" >/dev/null; then
  echo "Account/group conflict: $account" >&2; exit 1
 fi
done
echo MKM_PRIMARY_IDENTITY_PREFLIGHT_OK
# Never delete partial identities or keys on error; explicit review is required.
trap 'rc=$?; if ((rc)); then echo "PRIMARY_IDENTITY_PREPARATION_INTERRUPTED: inspect partial resources; do not rerun blindly" >&2; fi' EXIT
for account in "${accounts[@]}"; do
 useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
done
groupadd --system mkm_primary_gateway_frontend
groupadd --system mkm_primary_monitor_frontend
[[ -d "$base" ]] || install -d -o root -g root -m 0755 "$base"
[[ -d "$state" ]] || install -d -o root -g root -m 0755 "$state"
install -d -o root -g root -m 0755 "$root" "$state/primary"
install -d -o root -g root -m 0700 "$root/wireguard" "$root/services" "$root/gateway"
# Public CA is readable by clients. Private key belongs only to signer.
install -d -o root -g root -m 0755 "$root/pki" "$root/maintenance"
install -d -o root -g mkm_primary_maintenance -m 0750 "$root/maintenance/keys"
install -d -o mkm_primary_maintenance -g mkm_primary_maintenance -m 0700 "$state/primary/renewal"
install -d -o mkm_primary_renewal_verify -g mkm_primary_renewal_verify -m 0700 "$state/primary/verify"
wg genkey > "$root/wireguard/hub.key"
wg pubkey < "$root/wireguard/hub.key" > "$root/wireguard/hub.pub"
chmod 0600 "$root/wireguard/hub.key"
openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 1825 \
 -subj '/CN=MKM Primary Provisioning CA' \
 -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
 -addext 'keyUsage=critical,keyCertSign,cRLSign' \
 -keyout "$root/pki/ca.key" -out "$root/pki/ca.crt" >/dev/null 2>&1
chown mkm_primary_cert_manager:mkm_primary_cert_manager "$root/pki/ca.key"
chmod 0600 "$root/pki/ca.key"
chmod 0644 "$root/pki/ca.crt"
openssl verify -CAfile "$root/pki/ca.crt" -no-CApath -no-CAstore "$root/pki/ca.crt"
openssl x509 -in "$root/pki/ca.crt" -checkend 7862400 -noout
test "$(openssl pkey -in "$root/pki/ca.key" -pubout | sha256sum)" = "$(openssl x509 -in "$root/pki/ca.crt" -pubkey -noout | sha256sum)"
test "$(wg pubkey < "$root/wireguard/hub.key")" = "$(cat "$root/wireguard/hub.pub")"
fp="$(openssl x509 -in "$root/pki/ca.crt" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
[[ "$fp" =~ ^[a-f0-9]{64}$ ]]
cat > "$root/services/certificate.env" <<EOF
MKM_DEPLOYMENT_PROFILE=primary
MKM_CERT_DB_SOCKET=/run/postgresql
MKM_CERT_DB_NAME=mikrotik_manager
MKM_CERT_DB_PORT=5432
MKM_CERT_CA_CERT=$root/pki/ca.crt
MKM_CERT_CA_KEY=$root/pki/ca.key
MKM_CERT_CA_FINGERPRINT=$fp
MKM_CERTIFICATE_MANAGER_ENABLED=0
MKM_CERT_RENEWAL_SIGN_ENABLED=0
MKM_CERT_RENEWAL_PLAN_ENABLED=0
EOF
runuser -u mkm_primary_cert_manager -- test -r "$root/pki/ca.key"
runuser -u mikrotik-api -- test -r "$root/pki/ca.crt"
for account in mikrotik-api "${accounts[@]}"; do
 if [[ "$account" != mkm_primary_cert_manager ]]; then
  if runuser -u "$account" -- test -r "$root/pki/ca.key"; then echo "Unexpected CA key access" >&2; exit 1; fi
 fi
 if runuser -u "$account" -- test -r "$root/wireguard/hub.key"; then echo "Unexpected hub key access" >&2; exit 1; fi
done
echo MKM_PRIMARY_IDENTITIES_PREPARED_OK
