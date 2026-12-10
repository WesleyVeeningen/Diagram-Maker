#!/usr/bin/env bash
# Downloads the pinned official DuckDB release, checks its SHA-256 against the value below and
# wraps it into Vendor/DuckDB.xcframework, the binary target `CDuckDB` in Package.swift.
# No DuckDB source is compiled. Idempotent: a finished build for this exact pin is kept.
#
# Upgrading DuckDB is a deliberate PR that changes DUCKDB_VERSION and DUCKDB_SHA256 together
# (docs/mac/architecture.md §6.1). Take the hash from a download you checked yourself.
set -euo pipefail

DUCKDB_VERSION="v2.0.1"
DUCKDB_ASSET="duckdb-shared-libs-osx-universal.tar.gz"
DUCKDB_SHA256="9a4be5a2a31ad5bb8c92bf37f18d59b9c10a79b392d7848cabd6eb2e05837449"
DUCKDB_URL="https://github.com/duckdb/duckdb/releases/download/${DUCKDB_VERSION}/${DUCKDB_ASSET}"

cd "$(dirname "$0")/.."
vendor="Vendor"
framework="${vendor}/DuckDB.xcframework"
stamp="${vendor}/.duckdb-${DUCKDB_SHA256}"

if [[ -f "$stamp" && -d "$framework" ]]; then
    echo "DuckDB ${DUCKDB_VERSION} is already in ${framework}"
    exit 0
fi

mkdir -p "$vendor"
archive="${vendor}/${DUCKDB_ASSET}"
sha_of() { shasum -a 256 "$1" | cut -d ' ' -f 1; }

# A cached archive is only used when its hash matches; anything else is downloaded again
if [[ ! -f "$archive" || "$(sha_of "$archive")" != "$DUCKDB_SHA256" ]]; then
    echo "Downloading ${DUCKDB_URL}"
    curl -fsSL --retry 3 -o "${archive}.part" "$DUCKDB_URL"
    mv "${archive}.part" "$archive"
fi
actual="$(sha_of "$archive")"
if [[ "$actual" != "$DUCKDB_SHA256" ]]; then
    rm -f "$archive"
    echo "error: ${DUCKDB_ASSET} has SHA-256 ${actual}, expected ${DUCKDB_SHA256}" >&2
    exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/unpacked" "$work/headers"
tar -xzf "$archive" -C "$work/unpacked"

# Only the stable C header goes in, with a module map so Swift can `import CDuckDB`
cp "$work/unpacked/duckdb.h" "$work/headers/duckdb.h"
cat > "$work/headers/module.modulemap" <<'MODULEMAP'
module CDuckDB {
    header "duckdb.h"
    export *
}
MODULEMAP

rm -rf "$framework"
find "$vendor" -maxdepth 1 -name '.duckdb-*' -delete
xcodebuild -create-xcframework \
    -library "$work/unpacked/libduckdb.dylib" -headers "$work/headers" \
    -output "$framework" > /dev/null
touch "$stamp"
echo "Built ${framework} from DuckDB ${DUCKDB_VERSION}"
