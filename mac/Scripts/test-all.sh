#!/usr/bin/env bash
# Everything .github/workflows/mac.yml runs, locally, with no window.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== DuckDB (pinned release, checked against its SHA-256)"
Scripts/fetch-duckdb.sh

# The 1M-row file the DMQuery timing test reads. Generated, never committed (fixtures/.gitignore)
orders_1m="$(cd .. && pwd)/fixtures/orders-1m.csv"
if command -v node > /dev/null; then
    echo "== generate $orders_1m"
    node ../fixtures/scripts/generate-orders.js 1000000 "$orders_1m"
    export DM_ORDERS_1M="$orders_1m"
else
    echo "warning: node not found, the 1M-row tests are skipped" >&2
fi

echo "== swift format lint"
swift format lint --strict --recursive Package.swift Sources Tests

echo "== swift build"
swift build

echo "== swift test"
swift test

echo "== xcodegen + xcodebuild"
Scripts/make-project.sh
xcodebuild build \
    -project DiagramMaker.xcodeproj \
    -scheme DiagramMaker \
    -destination 'platform=macOS,arch=arm64' \
    -derivedDataPath .build/xcode \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    -quiet

echo "== app bundle: DuckDB embedded, rpath, signature (static, the app is never started)"
Scripts/check-app-bundle.sh .build/xcode/Build/Products/Debug/DiagramMaker.app
