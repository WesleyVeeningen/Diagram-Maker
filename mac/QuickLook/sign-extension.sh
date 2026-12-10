#!/usr/bin/env bash
# Build phase of the Quick Look extension targets (project.yml). Signs the .appex ad hoc, inside
# out, with its sandbox entitlements, so the app that embeds it signs and verifies: a bundle whose
# nested code is unsigned doesn't. Builds run with signing off until #114 brings the Developer ID,
# which DM_SIGN_IDENTITY then names, as in Scripts/embed-duckdb.sh.
set -euo pipefail

appex="${TARGET_BUILD_DIR:?}/${WRAPPER_NAME:?}"
entitlements="${SRCROOT:?}/${CODE_SIGN_ENTITLEMENTS:?}"
identity="${DM_SIGN_IDENTITY:--}"
sign() { codesign --force --sign "$identity" --timestamp=none "$@"; }

shopt -s nullglob
# Debug builds put the code in <name>.debug.dylib next to the executable
for dylib in "$appex"/Contents/MacOS/*.dylib "$appex"/Contents/Frameworks/*.dylib; do sign "$dylib"; done
sign --entitlements "$entitlements" "$appex"
codesign --verify --strict "$appex"
echo "sign-extension: signed $appex ($identity)"
