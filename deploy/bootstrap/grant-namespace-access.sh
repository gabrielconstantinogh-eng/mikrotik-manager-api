#!/bin/bash
# Run as root AFTER creation of the dedicated namespace. No host route changes.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[ "$(id -u)" = 0 ]
DIR=/run/netns
REF=$DIR/mkm-vpn
ACCOUNT=mkm_bootstrap_proof
[ -d "$DIR" ] && [ ! -L "$DIR" ] && [ -e "$REF" ] && [ ! -L "$REF" ]
[ "$(stat -c '%u:%g' "$DIR")" = 0:0 ]
mode=$(stat -c '%a' "$DIR")
(( (8#$mode & 022) == 0 ))
# Keep an existing working permission configuration intact.
if runuser -u "$ACCOUNT" -- stat "$REF" >/dev/null 2>&1; then
    exit 0
fi
# Do not recalculate an existing ACL mask and accidentally widen other grants.
# A nonstandard ACL must be reviewed by the administrator.
command -v getfacl >/dev/null
command -v setfacl >/dev/null
acl=$(getfacl -cp -- "$DIR")
if grep -Ev '^(user::[rwx-]{3}|group::[rwx-]{3}|other::[rwx-]{3}|[[:space:]]*)$' <<< "$acl" >/dev/null; then
    echo 'ACL existente em /run/netns; revisar manualmente.' >&2
    exit 1
fi
setfacl -m "u:$ACCOUNT:--x" -- "$DIR"
runuser -u "$ACCOUNT" -- stat "$REF" >/dev/null
