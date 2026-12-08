#!/bin/bash
# Only for stopping the named hub service; never replace its namespace manually.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[ "$(id -u)" = 0 ]
ip -n mkm-vpn link del dev mkm-hub
ip netns delete mkm-vpn
