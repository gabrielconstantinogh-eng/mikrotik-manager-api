#!/usr/bin/env bash
# Read-only discovery for the physical lab. No secret-bearing environment
# contents, private keys, passwords, JWTs or role password hashes.
set -euo pipefail
test "$(id -u)" = 0
printf '\n===== LAB SERVICES =====\n'
systemctl list-units --all --type=service --no-legend --plain |
    awk '$1 ~ /^(mikrotik|mkm).*\.service$/ {print $1,$3,$4}'
while read -r unit; do
    [[ -n "$unit" ]] || continue
    echo "--- $unit"
    systemctl show "$unit" -p User -p Group -p WorkingDirectory \
        -p FragmentPath -p EnvironmentFiles -p SupplementaryGroups
done < <(systemctl list-units --all --type=service --no-legend --plain |
    awk '$1 ~ /^(mikrotik|mkm).*api.*\.service$/ {print $1}')
printf '\n===== LAB LISTENERS =====\n'
ss -H -ltnp '( sport = :3001 or sport = :55432 )'
ss -H -lx | grep -F '.s.PGSQL.55432' || true
printf '\n===== CONTAINERS (NAMES ONLY) =====\n'
docker ps --format '{{.Names}} {{.Image}} {{.Ports}}'
printf '\n===== LAB NAMESPACE =====\n'
ip netns list
ip netns exec mkm-vpn ip -j -4 route get 10.10.0.4
ip netns exec mkm-vpn wg show interfaces
if command -v nc >/dev/null; then
    if ip netns exec mkm-vpn nc -z -w 3 10.10.0.4 8291 >/dev/null 2>&1; then
        echo LAB_WINBOX_TCP_REACHABLE
    else
        echo LAB_WINBOX_TCP_NOT_REACHABLE
    fi
fi
printf '\n===== LAB DATABASE =====\n'
if runuser -u postgres -- psql -X -w -h /run/postgresql -p 55432 \
    -d mkm_routeros_lab -v ON_ERROR_STOP=1 -P pager=off <<'SQL'
BEGIN READ ONLY;
SELECT current_database(), current_user;
SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 4;
SELECT id, name, provisioning_reservation_id FROM public.equipments WHERE id=3;
SELECT id, address, state FROM public.provisioning_reservations WHERE id=4;
SELECT rolname,rolcanlogin,rolsuper,rolcreaterole FROM pg_roles
 WHERE rolname ~ '^(mkm_|mikrotik)' ORDER BY rolname;
SELECT pg_get_userbyid(datdba) AS database_owner FROM pg_database
 WHERE datname=current_database();
SELECT line_number,type,database,user_name,auth_method
 FROM pg_hba_file_rules WHERE type='local' ORDER BY line_number;
ROLLBACK;
SQL
then
    echo LAB_DB_PREFLIGHT_OK
else
    echo LAB_DB_LOCAL_PEER_UNAVAILABLE
fi
echo GATEWAY_PHYSICAL_PREFLIGHT_COMPLETE
