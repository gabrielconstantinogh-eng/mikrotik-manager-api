#!/bin/bash
# Root-only readiness probe inside the dedicated namespace; never sends secrets.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[ "$(id -u)" = 0 ]
unit=mikrotik-bootstrap-proof.service
for ((i=0; i<15; i++)); do
    pid=$(systemctl show "$unit" -p MainPID --value)
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && systemctl is-active --quiet "$unit"; then
        code=$(ip netns exec mkm-vpn curl --noproxy '*' --max-time 2 -sS -o /dev/null -w '%{http_code}' \
            -X POST -H 'Content-Type: application/json' -d '{}' http://10.10.0.1:8787/proof 2>/dev/null) || code=000
        if [ "$code" = 400 ] && systemctl is-active --quiet "$unit" &&
            [ "$(systemctl show "$unit" -p MainPID --value)" = "$pid" ]; then
            echo 'Bootstrap Proof pronto (HTTP 400 esperado).'
            exit 0
        fi
    fi
    sleep 1
done
systemctl show "$unit" -p ActiveState -p SubState -p Result -p NRestarts >&2
exit 1
