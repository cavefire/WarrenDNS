#!/bin/sh
set -e
# deb passes "remove", rpm 0 = really removed, not an upgrade
if [ "$1" = "remove" ] || [ "$1" = "0" ]; then
    if [ -d /run/systemd/system ]; then
        systemctl disable --now warrendns-update.path >/dev/null 2>&1 || true
        systemctl disable --now warrendns >/dev/null 2>&1 || true
    fi
fi
