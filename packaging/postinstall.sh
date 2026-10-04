#!/bin/sh
set -e
if [ -d /run/systemd/system ]; then
    systemctl daemon-reload >/dev/null 2>&1 || true
    # stays off if someone masked it
    systemctl enable --now warrendns-update.path >/dev/null 2>&1 || true
    # upgrade
    if systemctl is-active --quiet warrendns; then
        systemctl restart warrendns || true
    else
        echo "Start WarrenDNS with: systemctl enable --now warrendns"
        echo "Settings are in /etc/warrendns/warrendns.env, data in /var/lib/warrendns."
    fi
fi
