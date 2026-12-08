#!/bin/bash
# Isolated lab only; PostgreSQL must be a disposable Docker container
# with a filesystem socket, not a production connection string.
set -euo pipefail
[ "$#" = 1 ]
case "$1" in /tmp/mkm-runtime.*/socket) ;; *) echo 'Socket de laboratório inválido' >&2; exit 1;; esac
[ -S "$1/.s.PGSQL.5432" ]
# Resolve checkout before masking /run; leave host mounts untouched.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec unshare --mount --net --propagation private -- /bin/bash -c '
    set -euo pipefail
    mount -t tmpfs -o mode=0755 tmpfs /run
    mkdir -p /run/netns
    cd "$1"
    env -u PROVISIONING_TEST_DATABASE_URL -u MONITORING_TEST_DATABASE_URL \
        WIREGUARD_RUNTIME_TEST=1 WIREGUARD_RUNTIME_DB_SOCKET="$2" \
        node --test tests/wireguard/wireguardRuntime.test.js
' bash "$ROOT" "$1"
