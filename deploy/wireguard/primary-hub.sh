#!/bin/bash
# Primary hub only. Install from a root-owned reviewed release.
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
test "$(id -u)" = 0
test "$#" = 1
action="$1"
base=/etc/mikrotik-manager/primary/wireguard
ns=mkm-primary-vpn
iface=mkm-primary
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec 9>/run/lock/mkm-primary-hub.lock
flock -n 9
test -f "$base/hub.key" && test ! -L "$base/hub.key"
test "$(stat -c '%u:%a' "$base/hub.key")" = 0:600
pub="$(wg pubkey < "$base/hub.key")"
test "$pub" = "$(cat "$base/hub.pub")"
verify(){
 test "$(ip netns exec "$ns" wg show interfaces)" = "$iface"
 test "$(ip netns exec "$ns" wg show "$iface" public-key)" = "$pub"
 test "$(ip netns exec "$ns" wg show "$iface" listen-port)" = 51822
 test "$(ip -n "$ns" -4 -o addr show dev "$iface" | awk '{print $4}')" = 10.11.0.1/24
 test "$(ip netns exec "$ns" sysctl -n net.ipv4.ip_forward)" = 0
 test "$(ip netns exec "$ns" sysctl -n net.ipv6.conf.all.forwarding)" = 0
}
case "$action" in
 start)
  test ! -e "/run/netns/$ns" && test ! -L "/run/netns/$ns"
  # Detect host routes overlapping the dedicated management subnet.
  ip -j -4 route show table all | python3 -c 'import json,ipaddress,sys
target=ipaddress.ip_network("10.11.0.0/24")
for row in json.load(sys.stdin):
 dst=row.get("dst","default")
 if dst!="default" and ipaddress.ip_network(dst,strict=False).overlaps(target):
  sys.exit("Primary subnet overlaps host route")'
  bash "$script_dir/hub-up.sh" "$base/hub.key" "$script_dir/isolation-primary.nft" primary
  verify
  echo MKM_PRIMARY_HUB_STARTED_OK
  ;;
 check)
  verify
  ip netns exec "$ns" nft list table inet mkm_isolation >/dev/null
  echo MKM_PRIMARY_HUB_IDENTITY_OK
  ;;
 stop)
  verify
  # Do not destroy a namespace while workers are still inside it.
  pids="$(ip netns pids "$ns")"
  test -z "$pids" || { echo 'Primary namespace still in use' >&2; exit 1; }
  ip -n "$ns" link del dev "$iface"
  ip netns delete "$ns"
  echo MKM_PRIMARY_HUB_STOPPED_OK
  ;;
 *) exit 2;;
esac
