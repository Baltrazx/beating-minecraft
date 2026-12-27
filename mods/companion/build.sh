#!/bin/sh
# Builds the companion mod with nothing but a JDK 25: the game is not obfuscated since 26.1.
#   mods/companion/build.sh <server folder>    puts beater-companion.jar into its mods/
# Uses the docker image of the game servers for javac when there is none on this machine.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
server=$(cd "$1" && pwd)
if ! command -v javac >/dev/null; then
  exec docker run --rm -w /tmp --user "$(id -u):$(id -g)" --memory 700m --entrypoint sh -v "$here:/src:ro" -v "$server:/server" \
    "${JDK_IMAGE:-ghcr.io/pelican-eggs/yolks:java_25}" /src/build.sh /server
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/api" "$work/out"
# Fabric's API is a jar full of jars
(cd "$work/api" && jar xf "$(ls "$server"/mods/fabric-api-*.jar | head -1)" META-INF/jars)
path=$(find "$server/versions" "$server/libraries" "$work/api" -name '*.jar' | tr '\n' ':')
javac -nowarn -proc:none --release 25 -cp "$path" -d "$work/out" "$here"/src/beater/companion/*.java
cp "$here/resources/fabric.mod.json" "$work/out/"
jar cf "$server/mods/beater-companion.jar" -C "$work/out" .
echo "built $server/mods/beater-companion.jar"
