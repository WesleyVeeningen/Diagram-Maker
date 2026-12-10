#!/usr/bin/env bash
# Build phase of the DiagramMaker app target (project.yml), run after Xcode has copied the
# package's products. Makes sure libduckdb.dylib sits in Contents/Frameworks, where the app's
# rpath (@executable_path/../Frameworks) finds it, then signs the bundle inside out: the official
# library arrives signed by the DuckDB Foundation, and a bundle whose parts carry other
# identities doesn't verify. Ad hoc until #114 brings the Developer ID.
set -euo pipefail

app="${TARGET_BUILD_DIR:?}/${WRAPPER_NAME:?}"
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

# Inner code first: the library, then the executable's own dylibs (Debug builds put the code in
# DiagramMaker.debug.dylib), then the bundle with its entitlements
sign "$lib"
shopt -s nullglob
for dylib in "$app"/Contents/MacOS/*.dylib; do sign "$dylib"; done
sign --entitlements "${SRCROOT}/App/DiagramMaker.entitlements" "$app"
codesign --verify --strict --deep "$app"
echo "embed-duckdb: signed $app ($identity)"
