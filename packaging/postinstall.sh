#!/bin/sh
set -e
fresh=false
case "$1" in
    configure) [ -z "${2:-}" ] && fresh=true ;;
    1) fresh=true ;;
esac

if [ -d /run/systemd/system ]; then
    systemctl daemon-reload >/dev/null 2>&1 || true
    # stays off if someone masked it
    systemctl enable --now warrendns-update.path >/dev/null 2>&1 || true
    if [ "$fresh" = true ]; then
        if systemctl enable --now warrendns >/dev/null 2>&1; then
            echo "WarrenDNS is running. Open https://<host>:8443 to finish setup."
        else
            echo "Could not start WarrenDNS, see: journalctl -u warrendns"
        fi
        echo "Settings are in /etc/warrendns/warrendns.env, data in /var/lib/warrendns."
    # upgrade: leave it alone if the admin stopped or disabled it
    elif systemctl is-active --quiet warrendns; then
        systemctl restart warrendns || true
    fi
fi
