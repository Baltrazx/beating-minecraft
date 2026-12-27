#!/bin/sh
# Copies the present code as a version of its own, to compare it with a later one:
#   sh dev/blaze/freeze.sh <name>
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
to="$repo/data/blaze/versions/${1:?name of the version}"
[ -e "$to" ] && { echo "there is a version $1 already"; exit 1; }
mkdir -p "$to"
cd "$repo"
cp -r bot pathfinder mods shared config.json package.json "$to/"
mkdir "$to/web-viewer"
cp web-viewer/*.js "$to/web-viewer/"
ln -s "$repo/node_modules" "$to/node_modules"
