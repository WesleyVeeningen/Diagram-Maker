#!/usr/bin/env bash
# Generate mac/DiagramMaker.xcodeproj from project.yml. The project is git-ignored.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v xcodegen >/dev/null; then
    echo "xcodegen not found. Install it: brew install xcodegen (pinned: see README.md)" >&2
    exit 1
fi
xcodegen generate --spec project.yml --project .
