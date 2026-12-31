#!/usr/bin/env bash
# Backup and isolated restore only. Never apply SQL changes to the host DB.
set -Eeuo pipefail
umask 077
export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin GIT_OPTIONAL_LOCKS=0 SYSTEMD_PAGER=cat
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" -le 1
resume="${1:-}"
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env
test -z "$(git status --porcelain)"
exec 9>/run/lock/mkm-stage12-backup-rehearsal.lock
flock -n 9
docker image inspect postgres:16 >/dev/null
prod=/opt/mikrotik-manager/api
link=/opt/mkm-primary-runtime
release="$(readlink -e "$link")"
test -L "$link"
[[ "$release" =~ ^/opt/mkm-primary-[A-Za-z0-9._-]+$ ]]
test "$release" != "$link"
test -f "$release/src/app.js"
test -f "$release/src/monitor.js"
test -f "$prod/.env"
test -d /root/mkm-backups
test ! -L /root/mkm-backups
test "$(stat -c %u /root/mkm-backups)" = 0
mode="$(stat -c %a /root/mkm-backups)"
(( (8#$mode & 022) == 0 ))
# Conservative disk guard; archive size is not the only space requirement.
test "$(df -Pk /root/mkm-backups | awk 'NR==2{print $4}')" -ge 5242880
docker_root="$(docker info --format '{{.DockerRootDir}}')"
test "$(df -Pk "$docker_root" | awk 'NR==2{print $4}')" -ge 5242880
if [[ -n "$resume" ]];then
 [[ "$resume" =~ ^/root/mkm-backups/etapa12-preimplantacao\.[A-Za-z0-9]+$ ]]
 test -d "$resume" && test ! -L "$resume"
 test "$(stat -c '%u:%a' "$resume")" = '0:700'
 # Original archive stays immutable; a separate protected directory holds
 # all new logs, corrected role SQL and manifests for this attempt.
 backup="$resume"
else
 backup="$(mktemp -d /root/mkm-backups/etapa12-preimplantacao.XXXXXX)"
 chmod 700 "$backup"
fi
work="$backup"
cid=''
cleanup(){
 local rc=$?
 trap - EXIT
 if [[ -n "$cid" ]];then
  if ! docker rm -f -v "$cid" >/dev/null 2>&1;then
   echo 'MKM_BACKUP_CLONE_CLEANUP_FAILED' >&2;rc=1
  fi
 fi
 echo "Backup protegido: $backup"
 if [[ "$work" != "$backup" ]];then echo "Ensaio protegido: $work";fi
 if ((rc));then echo 'MKM_STAGE12_9_2_FAILED: preserve o backup e revise o diagnóstico; não implante.' >&2;fi
 exit "$rc"
}
trap cleanup EXIT
trap 'echo "MKM_BACKUP_REHEARSAL_FAILED linha $LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
# No ambient PG* variables, no TCP, no application credentials.
host_sql(){
 runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"
}
host_scalar(){ host_sql -Atq -c "$1"; }
test "$(host_scalar "SELECT current_database()||':'||current_setting('port')||':'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = 'mikrotik_manager:5432:mkm_primary_owner'
test "$(host_scalar "SELECT count(*) FROM public.schema_migrations")" = 38
test "$(host_scalar "SELECT max(version) FROM public.schema_migrations")" = 038_activation_lock_privileges.sql
test "$(host_scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
systemctl is-active --quiet mikrotik-api.service
systemctl is-active --quiet mikrotik-monitor.service
systemctl is-active --quiet mikrotik-retention.timer
health(){ test "$(curl --noproxy '*' --max-time 5 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)" = 200; }
health
# Stable service PIDs and runtime identity, without dumping argv or env.
baseline(){
 for u in mikrotik-api.service mikrotik-monitor.service;do
  systemctl show "$u" -p MainPID --value
 done
 readlink -e "$link"
}
before_runtime="$(baseline)"
if [[ -z "$resume" ]];then
printf '%s\n' "$before_runtime" > "$backup/runtime-baseline.txt"
git rev-parse HEAD > "$backup/candidate-revision.txt"
git -c safe.directory="$prod" -C "$prod" rev-parse HEAD > "$backup/original-checkout-revision.txt"
# Preserve exact existing config and runtime (including dependencies).
# This archive contains secrets. Never print or transmit it.
paths=("$release" "$link" "$prod/.env" /etc/mikrotik-manager /etc/postgresql/16/main /etc/systemd/system /etc/nginx)
archive_paths=()
for p in "${paths[@]}";do
 test -e "$p"
 archive_paths+=("${p#/}")
done
tar -C / -cpf "$backup/runtime-config.tar" -- "${archive_paths[@]}"
tar -tf "$backup/runtime-config.tar" > "$backup/runtime-config-list.txt"
# Logical dump is a consistent online snapshot. No ownership/ACL stripping.
# Role definitions below deliberately exclude password hashes, login and
# per-role settings; this is NOT a full cluster credential backup.
runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=2000' pg_dump -w -h /run/postgresql -p 5432 -Fc --create --lock-wait-timeout=5s mikrotik_manager > "$backup/mikrotik_manager.dump"
pg_restore --list "$backup/mikrotik_manager.dump" > "$backup/restore-list.txt"
# All non-built-in roles needed by preserved owners/ACLs; no login,
# password, replication or superuser in the clone. Keep original inherit
# and membership flags, but never import host authentication settings.
host_sql -Atq > "$backup/clone-roles.sql" <<'SQL'
SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS %s;',rolname,CASE WHEN rolinherit THEN 'INHERIT' ELSE 'NOINHERIT' END)
FROM pg_roles WHERE rolname !~ '^pg_' AND rolname<>'postgres' ORDER BY rolname;
SELECT format('GRANT %I TO %I WITH ADMIN %s, INHERIT %s, SET %s;',r.rolname,m.rolname,CASE WHEN a.admin_option THEN 'TRUE' ELSE 'FALSE' END,CASE WHEN a.inherit_option THEN 'TRUE' ELSE 'FALSE' END,CASE WHEN a.set_option THEN 'TRUE' ELSE 'FALSE' END)
FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid JOIN pg_roles m ON m.oid=a.member
WHERE m.rolname !~ '^pg_' AND m.rolname<>'postgres' ORDER BY r.rolname,m.rolname;
SQL
# Metadata verification, not a cryptographic offsite backup.
(cd "$backup" && sha256sum runtime-baseline.txt candidate-revision.txt original-checkout-revision.txt runtime-config.tar runtime-config-list.txt mikrotik_manager.dump restore-list.txt clone-roles.sql > SHA256SUMS && sha256sum -c SHA256SUMS)
echo MKM_PRIMARY_BACKUP_CREATED_OK
else
 # Verify only the known manifest entries, with no arbitrary paths.
 for name in runtime-baseline.txt candidate-revision.txt original-checkout-revision.txt runtime-config.tar runtime-config-list.txt mikrotik_manager.dump restore-list.txt clone-roles.sql SHA256SUMS;do
  test -f "$backup/$name" && test ! -L "$backup/$name"
  test "$(stat -c '%u:%a' "$backup/$name")" = '0:600'
 done
 test "$(wc -l < "$backup/SHA256SUMS")" = 8
 awk 'NF!=2 || length($1)!=64 || $1 !~ /^[a-f0-9]+$/ || $2 !~ /^(runtime-baseline\.txt|candidate-revision\.txt|original-checkout-revision\.txt|runtime-config\.tar|runtime-config-list\.txt|mikrotik_manager\.dump|restore-list\.txt|clone-roles\.sql)$/ || seen[$2]++ {exit 1}' "$backup/SHA256SUMS"
 (cd "$backup" && sha256sum --strict -c SHA256SUMS)
 work="$(mktemp -d "$backup/rehearsal.XXXXXX")"
 echo MKM_PRIMARY_BACKUP_REUSED_OK
fi
# Normalize only GRANT option tokens from the original generated SQL.
# Reject unexpected lines rather than execute arbitrary role definitions.
python3 - "$backup/clone-roles.sql" "$work/clone-roles-normalized.sql" <<'PY'
import re, sys
ident = r'(?:[a-z_][a-z0-9_$]*|"(?:[^"\r\n]|"")+")'
create = re.compile(r'CREATE ROLE '+ident+r' NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS (?:INHERIT|NOINHERIT);')
grant = re.compile(r'(GRANT '+ident+r' TO '+ident+r' WITH ADMIN )(t|f|TRUE|FALSE)(, INHERIT )(t|f|TRUE|FALSE)(, SET )(t|f|TRUE|FALSE);')
def boolean(v):
    return {'t':'TRUE','f':'FALSE','TRUE':'TRUE','FALSE':'FALSE'}[v]
with open(sys.argv[1], encoding='utf8') as source, open(sys.argv[2], 'x', encoding='utf8') as target:
    for line in source:
        line=line.rstrip('\n')
        if create.fullmatch(line):
            target.write(line+'\n')
        else:
            m=grant.fullmatch(line)
            if not m:
                raise SystemExit('Unexpected role definition; review locally')
            a,b,c,d,e,f=m.groups()
            target.write(a+boolean(b)+c+boolean(d)+e+boolean(f)+';\n')
PY
echo MKM_PRIMARY_CLONE_ROLES_NORMALIZED_OK
# Network none, no host mounts, no host database socket, no port publishing.
cid="$(docker run --rm -d --network none --pull never --memory=512m --cpus=0.60 -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" postgres:16)"
test "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{.HostConfig.AutoRemove}} {{len .HostConfig.Binds}}' "$cid")" = 'none true 0'
ready=0
for i in {1..60};do
 if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1;then ready=1;break;fi
 sleep 1
done
test "$ready" = 1
sql(){ docker exec -i "$cid" psql -X -w -U postgres -d mikrotik_manager -v ON_ERROR_STOP=1 "$@"; }
scalar(){ sql -Atq -c "$1"; }
docker exec -i "$cid" psql -X -w -U postgres -d postgres -v ON_ERROR_STOP=1 < "$work/clone-roles-normalized.sql" > "$work/restore-roles.log" 2>&1
docker exec -i "$cid" pg_restore -w -U postgres -d postgres --create --exit-on-error < "$backup/mikrotik_manager.dump" > "$work/restore.log" 2>&1
test "$(scalar "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = mkm_primary_owner
test "$(scalar "SELECT count(*) FROM public.schema_migrations")" = 38
test "$(scalar "SELECT max(version) FROM public.schema_migrations")" = 038_activation_lock_privileges.sql
test "$(scalar "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND pg_get_userbyid(c.relowner)<>'mkm_primary_owner'")" = 0
echo MKM_PRIMARY_BACKUP_RESTORED_OK
# Snapshot every original table (including encrypted data and session rows)
# via sorted row digests; exclude only the intentional migration ledger.
# No raw rows or hashes are printed. Save manifests root-only.
scalar "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname<>'schema_migrations' ORDER BY c.relname" > "$work/original-tables.txt"
test "$(wc -l < "$work/original-tables.txt")" = 32
fingerprint(){
 local table
 while IFS= read -r table;do
  [[ "$table" =~ ^[a-z][a-z0-9_]*$ ]] || return 1
  printf '%s ' "$table"
  # Streaming outer SHA256 avoids a large string_agg in PostgreSQL.
  sql -Atq -c "SET TIME ZONE 'UTC'; SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') FROM public.$table t ORDER BY 1" | sha256sum | awk '{print $1}'
 done < "$work/original-tables.txt"
}
fingerprint > "$work/data-before.sha256"
# Preserve sequence state for all original sequences.
scalar "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname" > "$work/original-sequences.txt"
sequence_state(){
 local seq
 while IFS= read -r seq;do
  [[ "$seq" =~ ^[a-z][a-z0-9_]*$ ]] || return 1
  printf '%s ' "$seq"; scalar "SELECT last_value,is_called FROM public.$seq"
 done < "$work/original-sequences.txt"
}
sequence_state > "$work/sequences-before.txt"
echo '===== MIGRATIONS 039–060 (CLONE) ====='
count=0
for migration in migrations/[0-9][0-9][0-9]_*.sql;do
 name="${migration##*/}"
 [[ "$name" > '038_zzzz' && "$name" < '061_' ]] || continue
 printf 'Applying %s\n' "$name"
 { printf '%s\n' 'SET ROLE mkm_primary_owner;'; cat "$migration"; } | sql >> "$work/migrations.log" 2>&1
 count=$((count+1))
 grant=''
 case "$name" in
  046_*) grant=worker-roles.sql;;
  047_*) grant=worker-rate-grants.sql;;
  048_*) grant=worker-retention-grants.sql;;
  049_*) grant=worker-scope-grants.sql;;
  050_*) grant=worker-contract-grants.sql;;
  052_*) grant=worker-runtime-grants.sql;;
  056_*) grant=worker-materialization-grants.sql;;
  059_*) grant=enrollment-role.sql;;
  060_*) grant=telegram-start-grants.sql;;
 esac
 if [[ -n "$grant" ]];then sql < "deploy/notifications/$grant" >> "$work/migrations.log" 2>&1;fi
done
test "$count" = 22
test "$(scalar 'SELECT count(*) FROM public.schema_migrations')" = 60
test "$(scalar 'SELECT max(version) FROM public.schema_migrations')" = 060_notification_telegram_start.sql
# Exact ledger membership, not just count and maximum.
printf '%s\n' migrations/[0-9][0-9][0-9]_*.sql | sed 's|^migrations/||' | sort > "$work/expected-migrations.txt"
scalar 'SELECT version FROM public.schema_migrations ORDER BY version' > "$work/restored-migrations.txt"
cmp -s "$work/expected-migrations.txt" "$work/restored-migrations.txt"
echo MKM_PRIMARY_MIGRATIONS_039_060_OK
fingerprint > "$work/data-after.sha256"
sequence_state > "$work/sequences-after.txt"
cmp -s "$work/data-before.sha256" "$work/data-after.sha256"
cmp -s "$work/sequences-before.txt" "$work/sequences-after.txt"
echo MKM_PRIMARY_EXISTING_DATA_UNCHANGED_OK
# Fail closed on capture, new queue or any excessive role access.
sql < tests/notifications/primaryUpgradeCloneChecks.sql > "$work/clone-checks.log" 2>&1
echo MKM_PRIMARY_NOTIFICATION_ACL_CLONE_OK
echo MKM_PRIMARY_CAPTURE_DISABLED_OK
# Production unchanged checks: no migrations, no new notification roles,
# no service restart or symlink change attributable to this rehearsal.
test "$(host_scalar 'SELECT count(*) FROM public.schema_migrations')" = 38
test "$(host_scalar "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
test "$(baseline)" = "$before_runtime"
systemctl is-active --quiet mikrotik-retention.timer
health
echo MKM_PRIMARY_PRODUCTION_UNCHANGED_OK
docker rm -f -v "$cid" >/dev/null
cid=''
echo MKM_PRIMARY_CLONE_REMOVED_OK
echo MKM_STAGE12_9_2_REHEARSAL_OK
