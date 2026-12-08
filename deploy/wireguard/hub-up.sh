#!/bin/bash
# Root-only setup. Run from the host for deployment, from an isolated
# mount/network namespace for tests. No host firewall/route changes.
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
NS=mkm-vpn
IFACE=mkm-hub
[ "$#" = 2 ]
KEY="$1"
POLICY="$2"
PORT=51821

[ "$(id -u)" = 0 ]
[ -f "$KEY" ] && [ ! -L "$KEY" ] && [ "$(stat -c '%u:%a' "$KEY")" = '0:600' ]
[ -f "$POLICY" ] && [ ! -L "$POLICY" ] && [ "$(stat -c '%u' "$POLICY")" = 0 ]
# nft config must be administrator-owned, not group/world writable.
mode="$(stat -c '%a' "$POLICY")"
(( (8#$mode & 022) == 0 ))
if [ -e "/run/netns/$NS" ] || ip link show dev "$IFACE" >/dev/null 2>&1; then
    echo "Namespace/interface MKM já existe; recusando alteração." >&2
    exit 1
fi
created_ns=0
created_link=0
cleanup() {
    status=$?
    if [ "$status" != 0 ]; then
        if [ "$created_link" = 1 ]; then ip link del dev "$IFACE" 2>/dev/null || true; fi
        if [ "$created_ns" = 1 ]; then
            ip -n "$NS" link del dev "$IFACE" 2>/dev/null || true
            ip netns del "$NS" 2>/dev/null || true
        fi
    fi
}
trap cleanup EXIT
ip netns add "$NS"
created_ns=1
# Socket UDP remains in the birth namespace, interface moves to MKM.
ip link add dev "$IFACE" type wireguard
created_link=1
ip link set dev "$IFACE" netns "$NS"
created_link=0
ip netns exec "$NS" wg set "$IFACE" private-key "$KEY" listen-port "$PORT"
ip -n "$NS" address add 10.10.0.1/24 dev "$IFACE"
ip netns exec "$NS" sysctl -qw net.ipv4.ip_forward=0
ip netns exec "$NS" sysctl -qw net.ipv6.conf.all.forwarding=0
ip netns exec "$NS" nft -f "$POLICY"
ip -n "$NS" link set lo up
ip -n "$NS" link set dev "$IFACE" up
echo "Hub dedicado preparado (UDP $PORT)."
