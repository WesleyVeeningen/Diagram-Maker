#!/usr/bin/env bash
# A static check that the built app can start, without starting it (the headless rule):
# every @rpath library its Mach-O files load resolves inside the bundle through their LC_RPATH
# entries, libduckdb.dylib resolves to Contents/Frameworks, and the signature verifies.
#   Scripts/check-app-bundle.sh path/to/DiagramMaker.app
set -euo pipefail
app="${1:?usage: check-app-bundle.sh DiagramMaker.app}"
app="$(cd "$app" && pwd)"
executable_dir="$app/Contents/MacOS"
main="$executable_dir/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
status=0

# LC_RPATH entries of a Mach-O, with @executable_path and @loader_path filled in
rpaths_of() {
    local loader_dir
    loader_dir="$(dirname "$1")"
    otool -l "$1" | awk '/LC_RPATH/ { getline; getline; print $2 }' | while read -r path; do
        path="${path//@executable_path/$executable_dir}"
        echo "${path//@loader_path/$loader_dir}"
    done
}

for binary in "$executable_dir"/*; do
    [[ -f "$binary" ]] || continue
    # dyld searches the image's own rpaths, then those of the executable that loaded it
    rpaths=()
    while read -r path; do rpaths+=("$path"); done < <(rpaths_of "$binary"; rpaths_of "$main")

    while read -r dependency; do
        name="${dependency#@rpath/}"
        found=""
        for rpath in ${rpaths[@]+"${rpaths[@]}"}; do
            # Only places inside the bundle count: the build folder is gone on another Mac
            case "$rpath" in "$app"/*) ;; *) continue ;; esac
            if [[ -f "$rpath/$name" ]]; then
                found="$(cd "$(dirname "$rpath/$name")" && pwd)/$(basename "$name")"
                break
            fi
        done
        if [[ -z "$found" ]]; then
            echo "FAIL $(basename "$binary"): $dependency does not resolve inside the bundle"
            status=1
        else
            echo "ok   $(basename "$binary"): $dependency -> ${found#"$app"/}"
            if [[ "$name" == "libduckdb.dylib" && "$found" != "$app/Contents/Frameworks/libduckdb.dylib" ]]; then
                echo "FAIL libduckdb.dylib resolves to $found, not Contents/Frameworks"
                status=1
            fi
        fi
    done < <(otool -L "$binary" | awk 'NR > 1 && $1 ~ /^@rpath\// { print $1 }')
done

if ! otool -L "$executable_dir"/* 2>/dev/null | grep -q "@rpath/libduckdb.dylib"; then
    echo "FAIL nothing in Contents/MacOS loads libduckdb.dylib"
    status=1
fi

if codesign --verify --strict --deep --verbose=1 "$app"; then
    echo "ok   codesign --verify"
else
    status=1
fi
exit $status
