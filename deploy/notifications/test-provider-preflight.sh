#!/usr/bin/env bash
# Read-only external checks. No DB, no messages, no production files.
set -Eeuo pipefail
umask 077
set +x
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
test ! -e .env
test -z "$(git status --porcelain)"
test -t 0
dir="$(mktemp -d /tmp/mkm-provider-preflight.XXXXXX)"
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
read -rsp 'Token do bot exclusivo de laboratório: ' token; echo
read -rsp 'Chave API Brevo de laboratório: ' brevo; echo
read -rp 'Remetente Brevo já validado: ' sender
[[ "$token" =~ ^[1-9][0-9]{4,19}:[A-Za-z0-9_-]{20,100}$ ]]
printf '%s\n' "$token" >"$dir/telegram-token"
printf '%s\n' "${token%%:*}" >"$dir/telegram-bot-id"
printf '%s\n' "$brevo" >"$dir/brevo-key"
printf '%s\n' "$sender" >"$dir/brevo-sender"
unset token brevo sender
openssl rand -base64 32 >"$dir/vault-encryption"
openssl rand -base64 32 >"$dir/vault-lookup"
# No exported secrets. Remove proxy/Node overrides for this invocation.
env -u NODE_OPTIONS -u NODE_PATH -u NODE_EXTRA_CA_CERTS -u NODE_TLS_REJECT_UNAUTHORIZED -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy CREDENTIALS_DIRECTORY="$dir" node scripts/notification-provider-preflight.js
