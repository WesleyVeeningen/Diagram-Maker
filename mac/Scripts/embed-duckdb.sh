#!/usr/bin/env bash
# Build phase of the SignApp target (project.yml), run once the DiagramMaker app target is
# complete, so everything Xcode copies into the app is in it: Swift's back-deployment libraries
# (libswiftCompatibilitySpan.dylib for swift-nio, #104), the packages' resource bundles and
# Info.plist arrive after an app target's last phase. Makes sure libduckdb.dylib sits in
# Contents/Frameworks, where the app's rpath (@executable_path/../Frameworks) finds it, then signs
# the bundle inside out: the official library arrives signed by the DuckDB Foundation, and a
# bundle whose parts carry other identities doesn't verify. Ad hoc until #114 brings the
# Developer ID.
set -euo pipefail

app="${TARGET_BUILD_DIR:?}/${DM_APP_WRAPPER:?}"
frameworks="$app/Contents/Frameworks"
lib="$frameworks/libduckdb.dylib"
vendored="${SRCROOT:?}/Vendor/DuckDB.xcframework/macos-arm64_x86_64/libduckdb.dylib"

mkdir -p "$frameworks"
if [[ ! -f "$lib" ]]; then
    echo "embed-duckdb: copying $vendored"
    cp "$vendored" "$lib"
fi

identity="${DM_SIGN_IDENTITY:--}"
sign() { codesign --force --sign "$identity" --timestamp=none "$@"; }

# Inner code first: the libraries, then the executable's own dylibs (Debug builds put the code in
# DiagramMaker.debug.dylib), then the bundle with its entitlements
shopt -s nullglob
for dylib in "$frameworks"/*.dylib; do sign "$dylib"; done
for dylib in "$app"/Contents/MacOS/*.dylib; do sign "$dylib"; done
sign --entitlements "${SRCROOT}/App/DiagramMaker.entitlements" "$app"
codesign --verify --strict --deep "$app"
echo "embed-duckdb: signed $app ($identity)"
