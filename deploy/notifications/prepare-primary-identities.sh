#!/usr/bin/env bash
# Explicit opt-in: create only OS identities and credential files.
# No database writes, group changes to existing API, unit installation or reload.
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin GIT_OPTIONAL_LOCKS=0 SYSTEMD_PAGER=cat
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test "$(id -u)" = 0
test "$#" = 1 && test "$1" = PREPARE-NOTIFICATION-IDENTITIES
test "$(git branch --show-current)" = feature/stage-12-notifications
test ! -e .env
test -z "$(git status --porcelain)"
test -t 0
exec 9>/run/lock/mkm-notification-identities.lock
flock -n 9
base=/etc/mikrotik-manager
dest="$base/notifications"
stage=''
cleanup(){
 local rc=$?
 if [[ -n "$stage" ]];then rm -rf -- "$stage";fi
 if ((rc));then echo 'MKM_NOTIFICATION_PREPARATION_INTERRUPTED: preserve any installed identities/credentials; review before retry.' >&2;fi
}
trap cleanup EXIT
trap 'printf "MKM_NOTIFICATION_PREPARATION_FAILED linha %s\n" "$LINENO" >&2' ERR
trap 'exit 130' INT
trap 'exit 143' TERM
trusted_dir(){
 local d="$1" mode
 while :;do
  test -d "$d" && test ! -L "$d"
  test "$(stat -c %u "$d")" = 0
  mode="$(stat -c %a "$d")"
  (( (8#$mode & 022) == 0 ))
  [[ "$d" = / ]] && break
  d="$(dirname "$d")"
 done
}
trusted_dir "$base"
test ! -e "$dest" && test ! -L "$dest"
test ! -e /opt/mikrotik-manager/notification-runtime && test ! -L /opt/mikrotik-manager/notification-runtime
test ! -e /opt/mkm-notification-runtime && test ! -L /opt/mkm-notification-runtime
test ! -e /run/mkm-notification-enrollment
roles=(mkm_notify_publish mkm_notify_telegram mkm_notify_poll mkm_notify_email mkm_notify_digest mkm_notify_maintenance mkm_notify_enroll)
units=(mikrotik-enrollment-broker.service)
for mode in publisher telegram telegram-poll email digest maintenance;do units+=("mikrotik-notification-$mode.service");done
for role in "${roles[@]}";do
 if getent passwd "$role" >/dev/null || getent group "$role" >/dev/null;then echo "Identity already exists: $role" >&2;exit 1;fi
done
for unit in "${units[@]}";do
 test "$(systemctl show "$unit" -p LoadState --value)" = not-found
done
sql(){ runuser -u postgres -- env -i PATH=/usr/bin:/bin PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' psql -X -w -h /run/postgresql -p 5432 -d mikrotik_manager -v ON_ERROR_STOP=1 -Atq -c "$1"; }
test "$(sql "SELECT current_database()||':'||current_setting('port')||':'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = 'mikrotik_manager:5432:mkm_primary_owner'
test "$(sql "SELECT count(*) FROM public.schema_migrations")" = 38
test "$(sql "SELECT max(version) FROM public.schema_migrations")" = 038_activation_lock_privileges.sql
test "$(sql "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
test "$(sql "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL OR 'map=mkm_notification_peer'=ANY(options)")" = 0
test "$(sql "SELECT count(*) FROM pg_ident_file_mappings WHERE error IS NOT NULL OR map_name='mkm_notification_peer'")" = 0
baseline(){
 for unit in mikrotik-api.service mikrotik-monitor.service;do
  systemctl is-active --quiet "$unit" || return 1
  systemctl show "$unit" -p MainPID -p SupplementaryGroups -p WorkingDirectory
 done
 systemctl is-active --quiet mikrotik-retention.timer || return 1
 readlink -e /opt/mkm-primary-runtime
}
before="$(baseline)"
health(){ test "$(curl --noproxy '*' --max-time 5 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/health)" = 200; }
health
echo MKM_NOTIFICATION_IDENTITY_PREFLIGHT_OK
# Same filesystem as destination; secrets staged privately before any accounts
# are created. No secrets in command arguments, environment or shell history.
stage="$(mktemp -d "$base/.notifications-stage.XXXXXX")"
chown root:root "$stage"
chmod 0700 "$stage"
test "$(stat -c '%u:%a' "$stage")" = '0:700'
read -rsp 'Token Telegram destinado a producao: ' token; echo
read -rsp 'Chave API Brevo destinada a producao: ' brevo; echo
read -rp 'Remetente Brevo validado: ' sender
[[ "$token" =~ ^[1-9][0-9]{4,19}:[A-Za-z0-9_-]{20,100}$ ]] || { echo 'Token Telegram invalido' >&2;exit 1; }
[[ "$brevo" =~ ^[[:graph:]]{16,512}$ ]] || { echo 'Chave Brevo invalida' >&2;exit 1; }
printf '%s\n' "$token" > "$stage/telegram-token"
printf '%s\n' "${token%%:*}" > "$stage/telegram-bot-id"
printf '%s\n' "$brevo" > "$stage/brevo-key"
printf '%s\n' "$sender" > "$stage/brevo-sender"
unset token brevo sender
chown root:root "$stage/"*
openssl rand -base64 32 > "$stage/vault-encryption"
openssl rand -base64 32 > "$stage/vault-lookup"
# Real provider read-only preflight, no sends or polling.
env -i PATH=/usr/bin:/bin HOME=/root CREDENTIALS_DIRECTORY="$stage" /usr/bin/node scripts/notification-provider-preflight.js
echo MKM_NOTIFICATION_PERMANENT_CREDENTIALS_VALIDATED_OK
# Deliberately disabled env files; do not enable runtime-reviewed marker.
for mode in publisher telegram telegram-poll email digest maintenance;do
 printf '%s\n' MKM_NOTIFICATION_ENABLED=0 > "$stage/$mode.env"
done
printf '%s\n' MKM_NOTIFICATION_ENROLLMENT_ENABLED=0 > "$stage/enrollment.env"
# Explicit user/group creation; no reuse or silent repair of existing IDs.
for role in "${roles[@]}";do
 useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$role"
done
# Atomic move within the trusted parent; no overwrite if another path appears.
test ! -e "$dest" && test ! -L "$dest"
mv -T --no-clobber "$stage" "$dest"
test ! -e "$stage"
stage=''
test "$(stat -c '%u:%g:%a' "$dest")" = '0:0:700'
for role in "${roles[@]}";do
 test "$(id -u "$role")" != 0
 test "$(id -gn "$role")" = "$role"
 test "$(id -Gn "$role")" = "$role"
 test "$(getent passwd "$role" | cut -d: -f7)" = /usr/sbin/nologin
 test "$(getent passwd "$role" | cut -d: -f6)" = /nonexistent
 passwd -S "$role" | awk '$2=="L"{ok=1} END{exit !ok}'
done
echo MKM_NOTIFICATION_SEVEN_OS_IDENTITIES_OK
for name in vault-encryption vault-lookup telegram-token telegram-bot-id brevo-key brevo-sender publisher.env telegram.env telegram-poll.env email.env digest.env maintenance.env enrollment.env;do
 file="$dest/$name"
 test -f "$file" && test ! -L "$file"
 test "$(stat -c '%u:%g:%a' "$file")" = '0:0:600'
 for account in mikrotik-api "${roles[@]}";do
  if runuser -u "$account" -- test -r "$file";then echo 'Unexpected direct credential access' >&2;exit 1;fi
 done
done
echo MKM_NOTIFICATION_DIRECT_SECRET_ACCESS_DENIED_OK
# Keep group membership and database changes for controlled cutover.
if id -Gn mikrotik-api | tr ' ' '\n' | grep -Fxq mkm_notify_enroll;then exit 1;fi
test ! -e "$dest/runtime-reviewed"
test "$(sql 'SELECT count(*) FROM public.schema_migrations')" = 38
test "$(sql "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%'")" = 0
for unit in "${units[@]}";do test "$(systemctl show "$unit" -p LoadState --value)" = not-found;done
test "$(baseline)" = "$before"
health
echo MKM_NOTIFICATION_RUNTIME_GATES_CLOSED_OK
echo MKM_NOTIFICATION_EXISTING_SERVICES_UNCHANGED_OK
echo MKM_STAGE12_9_3_OS_CREDENTIALS_OK
