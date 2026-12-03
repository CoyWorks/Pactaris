#!/usr/bin/env bash
set -euo pipefail

# Installs the operator alert units. It does not enable the timer: add /etc/pactaris/alerts.json,
# send a test message, then enable it (docs/OPERATIONS_MONITORING.md).
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
install -d -m 0755 /usr/local/lib/pactaris
install -o root -g root -m 0644 "$source_dir/scripts/alert.py" /usr/local/lib/pactaris/alert.py
for extension in service timer; do
    unit="pactaris-alerts.$extension"
    install -o root -g root -m 0644 "$source_dir/deploy/systemd/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
