#!/usr/bin/env bash
# Prepare a candidate only. No unit installation, DB writes, HBA reload,
# group changes, production symlink changes or provider requests.
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin GIT_OPTIONAL_LOCKS=0 SYSTEMD_PAGER=cat
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" -ge 1 && test "$#" -le 2 && test "$1" = PREPARE-NOTIFICATION-RELEASE
prior="${2:-}"
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env
test -z "$(git status --porcelain)"
test -d node_modules
exec 9>/run/lock/mkm-notification-release.lock
flock -n 9
# Candidate must not live below the API-owned project tree.
for dir in / /opt;do
 test -d "$dir" && test ! -L "$dir" && test "$(stat -c %u "$dir")" = 0
 mode="$(stat -c %a "$dir")"; (( (8#$mode & 022) == 0 ))
done
test "$(df -Pk /opt | awk 'NR==2{print $4}')" -ge 5242880
for p in /opt/mkm-notification-runtime /opt/mikrotik-manager/notification-runtime /run/mkm-notification-enrollment /etc/mikrotik-manager/notifications/runtime-reviewed;do
 test ! -e "$p" && test ! -L "$p"
done
conf=/etc/mikrotik-manager/notifications
test ! -L "$conf"
test "$(stat -c '%u:%g:%a' "$conf")" = 0:0:700
roles=(mkm_notify_publish mkm_notify_telegram mkm_notify_poll mkm_notify_email mkm_notify_digest mkm_notify_maintenance mkm_notify_enroll)
modes=(publisher telegram telegram-poll email digest maintenance enrollment)
for role in "${roles[@]}";do
 test "$(id -u "$role")" != 0
 test "$(id -Gn "$role")" = "$role"
 test "$(getent passwd "$role" | cut -d: -f7)" = /usr/sbin/nologin
done
for mode in "${modes[@]}";do
 flag=MKM_NOTIFICATION_ENABLED
 [[ "$mode" != enrollment ]] || flag=MKM_NOTIFICATION_ENROLLMENT_ENABLED
 test "$(stat -c '%u:%g:%a' "$conf/$mode.env")" = 0:0:600
 test ! -L "$conf/$mode.env"
 test "$(cat "$conf/$mode.env")" = "$flag=0"
done
for name in vault-encryption vault-lookup telegram-token telegram-bot-id brevo-key brevo-sender;do
 test -f "$conf/$name" && test ! -L "$conf/$name"
 test "$(stat -c '%u:%g:%a' "$conf/$name")" = 0:0:600
done
if id -Gn mikrotik-api | tr ' ' '\n' | grep -Fxq mkm_notify_enroll;then exit 1;fi
sql(){ runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 -Atq -c "$1"; }
test "$(sql "SELECT current_database()||':'||current_setting('port')||':'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = 'mikrotik_manager:5432:mkm_primary_owner'
test "$(sql 'SELECT count(*) FROM public.schema_migrations')" = 38
test "$(sql 'SELECT max(version) FROM public.schema_migrations')" = 038_activation_lock_privileges.sql
test "$(sql "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
test "$(sql "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL OR 'map=mkm_notification_peer'=ANY(options)")" = 0
test "$(sql "SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL OR map_name='mkm_notification_peer'")" = 0
test "$(sql "SHOW hba_file")" = /etc/postgresql/16/main/pg_hba.conf
test "$(sql "SHOW ident_file")" = /etc/postgresql/16/main/pg_ident.conf
for u in deploy/notifications/*.service;do
 test "$(systemctl show "${u##*/}" -p LoadState --value)" = not-found
done
baseline(){
 for u in mikrotik-api.service mikrotik-monitor.service;do
  systemctl is-active --quiet "$u" || return 1
  systemctl show "$u" -p MainPID -p SupplementaryGroups -p WorkingDirectory
 done
 systemctl is-active --quiet mikrotik-retention.timer || return 1
 readlink -e /opt/mkm-primary-runtime
}
before="$(baseline)"
health(){ test "$(curl --noproxy '*' --max-time 5 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)" = 200; }
health
echo MKM_NOTIFICATION_RELEASE_PREFLIGHT_OK
stage="$(mktemp -d /opt/mkm-notification-stage.XXXXXX)"
chmod 0755 "$stage"
release="$stage/release"
plan="$stage/plan"
install -d -m 0755 "$release" "$release/deploy/notifications"
install -d -m 0700 "$plan" "$plan/units" "$plan/verify-units" "$plan/migrations" "$plan/grants"
tag="mkm-notify-stage-$(openssl rand -hex 6)"
probes=()
cleanup(){
 local rc=$?
 trap - EXIT
 for u in "${probes[@]}";do
  systemctl stop "$u" >/dev/null 2>&1 || true
  systemctl reset-failed "$u" >/dev/null 2>&1 || true
 done
 echo "Candidato protegido: $stage"
 if ((rc));then echo 'MKM_NOTIFICATION_RELEASE_STAGE_FAILED: preserve os arquivos para revisão; não implante.' >&2;fi
 exit "$rc"
}
trap cleanup EXIT
trap 'printf "MKM_NOTIFICATION_RELEASE_FAILED linha %s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
git rev-parse HEAD > "$plan/revision.txt"
printf '%s\n' "$before" > "$plan/baseline.txt"
# Exact tracked candidate code; reuse dependencies from the homologated
# checkout, no package installation/lifecycle scripts. Rebuild independently
# from lockfile before cutover if dependency provenance cannot be verified.
git archive HEAD src scripts package.json package-lock.json | tar -x -C "$release"
if [[ -n "$prior" ]];then
 [[ "$prior" =~ ^/opt/mkm-notification-stage\.[A-Za-z0-9]+$ ]]
 for d in "$prior" "$prior/release" "$prior/release/node_modules";do
  test -d "$d" && test ! -L "$d"
  test "$(stat -c %u "$d")" = 0
  mode="$(stat -c %a "$d")"; (( (8#$mode & 022) == 0 ))
 done
 cmp -s "$prior/release/package-lock.json" "$release/package-lock.json"
 # Prior stage has no completed manifest; use its dependencies only if
 # they match the homologated checkout byte-for-byte.
 diff -qr --no-dereference node_modules "$prior/release/node_modules" > "$plan/prior-dependencies-check.log"
 cp -a "$prior/release/node_modules" "$release/"
 echo MKM_NOTIFICATION_PRIOR_DEPENDENCIES_REUSED_OK
else
 cp -a node_modules "$release/"
fi
install -m 0644 deploy/notifications/primaryCredentialProbe.js "$release/deploy/notifications/primaryCredentialProbe.js"
chown -hR root:root "$release"
chmod -R a+rX,go-w "$release"
# Reject any copied symlink escaping the staged release.
python3 - "$release" <<'PY'
import os,sys
root=os.path.realpath(sys.argv[1])
for directory, dirs, files in os.walk(root, followlinks=False):
    for name in dirs+files:
        p=os.path.join(directory,name)
        if os.path.islink(p):
            target=os.path.realpath(p)
            if os.path.commonpath([root,target])!=root or not os.path.exists(target):
                raise SystemExit('Unsafe dependency symlink')
PY
(cd "$release" && env -i PATH=/usr/bin:/bin HOME=/root npm ls --omit=dev --all --json > "$plan/dependency-tree.json" 2>"$plan/dependency-check.log")
for entry in src/app.js src/monitor.js src/retention.js scripts/notification-worker.js scripts/notification-enrollment.js;do /usr/bin/node --check "$release/$entry";done
echo MKM_NOTIFICATION_RELEASE_STAGED_OK
# Prepare SQL ordering using identical interleaving from clone rehearsal.
# These files are artifacts only; no SQL writes in this script.
count=0
for migration in migrations/[0-9][0-9][0-9]_*.sql;do
 name="${migration##*/}"
 [[ "$name" > 038_zzzz && "$name" < 061_ ]] || continue
 install -m 0600 "$migration" "$plan/migrations/$name"
 printf 'owner\tmigrations/%s\n' "$name" >> "$plan/sql-order.tsv"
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
 if [[ -n "$grant" ]];then
  install -m 0600 "deploy/notifications/$grant" "$plan/grants/$grant"
  printf 'dba\tgrants/%s\n' "$grant" >> "$plan/sql-order.tsv"
 fi
done
test "$count" = 22
test "$(wc -l < "$plan/sql-order.tsv")" = 31
install -m 0600 tests/notifications/primaryUpgradeCloneChecks.sql "$plan/clone-checks.sql"
echo MKM_NOTIFICATION_MIGRATION_PLAN_OK
# Preserve existing rule content byte-for-byte; prepend restrictive HBA
# rules, append peer map. No change to actual files or PostgreSQL.
for name in pg_hba.conf pg_ident.conf;do
 src="/etc/postgresql/16/main/$name"
 test -f "$src" && test ! -L "$src"
 install -m 0600 "$src" "$plan/$name.before"
 stat -c '%u:%g:%a' "$src" > "$plan/$name.metadata"
done
{ cat deploy/notifications/worker-peer.hba.conf; printf '\n'; cat "$plan/pg_hba.conf.before"; } > "$plan/pg_hba.conf.proposed"
{ cat "$plan/pg_ident.conf.before"; printf '\n'; cat deploy/notifications/worker-peer.ident.conf; } > "$plan/pg_ident.conf.proposed"
cmp -s "$plan/pg_hba.conf.before" /etc/postgresql/16/main/pg_hba.conf
cmp -s "$plan/pg_ident.conf.before" /etc/postgresql/16/main/pg_ident.conf
echo MKM_NOTIFICATION_PEER_PLAN_OK
# Candidate units remain outside systemd search paths.
for u in deploy/notifications/*.service;do
 name="${u##*/}"
 install -m 0600 "$u" "$plan/units/$name"
 sed "s|/opt/mkm-notification-runtime|$release|g" "$u" > "$plan/verify-units/$name"
done
test "$(find "$plan/units" -maxdepth 1 -type f | wc -l)" = 7
systemd-analyze verify "$plan/verify-units/"*.service > "$plan/systemd-verify.log" 2>&1
echo MKM_NOTIFICATION_SEVEN_UNITS_VERIFIED_OK
# Real user and real credential mapping; transient units only, sequential,
# no provider or DB access, no production gate bypass. Probe only validates
# format, read isolation and importability. Never log values.
for mode in "${modes[@]}";do
 template="deploy/notifications/mikrotik-notification-$mode.service"
 [[ "$mode" != enrollment ]] || template=deploy/notifications/mikrotik-enrollment-broker.service
 props=()
 while IFS= read -r line;do
  case "$line" in
   User=*|Group=*|LoadCredential=*|NoNewPrivileges=*|CapabilityBoundingSet=*|AmbientCapabilities=*|ProtectSystem=*|ProtectHome=*|ProtectKernelTunables=*|ProtectKernelModules=*|ProtectKernelLogs=*|ProtectControlGroups=*|ProtectClock=*|PrivateTmp=*|PrivateDevices=*|RestrictNamespaces=*|RestrictSUIDSGID=*|RestrictRealtime=*|LockPersonality=*|LimitCORE=*|MemoryMax=*|CPUQuota=*|TasksMax=*|UMask=*|UnsetEnvironment=*) props+=("--property=$line");;
  esac
 done < "$template"
 u="$tag-$mode.service"; probes+=("$u")
 systemd-run --quiet --wait --collect --pipe --unit="$u" \
  --property=Type=oneshot --property=TimeoutStartSec=40s \
  --property=PrivateNetwork=yes --property=RestrictAddressFamilies=AF_UNIX \
  --property="WorkingDirectory=$release" "${props[@]}" \
  /usr/bin/node "$release/deploy/notifications/primaryCredentialProbe.js" "$mode"
done
echo MKM_NOTIFICATION_REAL_SYSTEMD_CREDENTIALS_OK
# Hash the candidate files, not secret sources. HBA copies may contain
# sensitive options; manifest and all plan data remain root-only.
(cd "$stage" && find release plan -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 -r sha256sum > "$plan/SHA256SUMS")
test "$(sql 'SELECT count(*) FROM public.schema_migrations')" = 38
test "$(sql "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
cmp -s "$plan/pg_hba.conf.before" /etc/postgresql/16/main/pg_hba.conf
cmp -s "$plan/pg_ident.conf.before" /etc/postgresql/16/main/pg_ident.conf
for u in deploy/notifications/*.service;do test "$(systemctl show "${u##*/}" -p LoadState --value)" = not-found;done
test ! -e "$conf/runtime-reviewed"
test "$(baseline)" = "$before"
health
echo MKM_NOTIFICATION_PRODUCTION_UNCHANGED_OK
echo MKM_STAGE12_9_3B_12_9_4_PREPARATION_OK
