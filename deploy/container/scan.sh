#!/usr/bin/env bash
set -euo pipefail
command -v trivy >/dev/null || { echo 'Install Trivy on the Docker host first.' >&2; exit 1; }
exec trivy image --scanners vuln --severity HIGH,CRITICAL --exit-code 1 "${1:-beezy-local:latest}"
