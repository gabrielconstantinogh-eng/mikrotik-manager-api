#!/usr/bin/env bash
# Read-only preflight. No service starts, restarts, migrations or credentials.
set -euo pipefail
test "$(id -u)" = 0
test -z "${PGHOST:-}${PGPORT:-}${PGDATABASE:-}${PGSERVICE:-}"
for unit in mkm-lab-api.service mkm-lab-monitor.service postgresql@16-mkm_lab.service; do
 printf '%s: ' "$unit"
 systemctl is-active "$unit" || true
done
echo '===== LAB DATABASE (READ ONLY) ====='
runuser -u postgres -- env PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000' \
 psql -X -w -h /run/postgresql -p 55432 -d mkm_routeros_lab -v ON_ERROR_STOP=1 <<'SQL'
BEGIN READ ONLY;
SELECT current_database(),current_setting('port'),current_setting('transaction_read_only');
SELECT count(*) AS migrations,max(version) AS latest_migration FROM public.schema_migrations;
SELECT e.id,e.name,e.host,s.enabled,s.status,s.last_check_at,
 round(extract(epoch FROM (statement_timestamp()-s.last_check_at))) AS observation_age_seconds,
 (SELECT count(*) FROM public.monitoring_events v
  WHERE v.equipment_id=e.id AND v.event_type='equipment_unreachable'
    AND v.resolved_at IS NULL) AS open_unreachable
FROM public.equipments e LEFT JOIN public.monitoring_settings s ON s.equipment_id=e.id
WHERE e.host='10.10.0.4' AND upper(e.name) IN ('LAB-MIKROTIK','LAB-FINAL');
ROLLBACK;
SQL
echo MKM_PHYSICAL_LAB_PREFLIGHT_READ_ONLY_OK
