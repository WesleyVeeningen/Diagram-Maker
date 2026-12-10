#!/usr/bin/env bash
# Everything .github/workflows/mac.yml runs, locally, with no window.
set -euo pipefail
cd "$(dirname "$0")/.."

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
