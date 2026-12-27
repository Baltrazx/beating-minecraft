#!/bin/sh
# Runs in the container of index.js: /game the client's files, /server the server's libraries (Fabric's
# loader is among them), /mods the jars, /src this folder. Writes looks.json to /out.
set -eu
jars=$(find /mods -name '*.jar' ! -name beater-companion.jar)
# Fabric's own copy of a library goes before the game's
path=$(find /server/net/fabricmc /server/org/ow2 -name '*.jar' | tr '\n' ':')$(find /game/libraries -name '*.jar' | tr '\n' ':')/game/client.jar

work=/tmp/looks; mkdir -p $work/api $work/out /tmp/run/mods
(cd $work/api && jar xf "$(echo "$jars" | grep /fabric-api- | head -1)" META-INF/jars) # a jar full of jars
javac -J-Xmx400m -nowarn -proc:none --release 25 -cp "$path:$(find $work/api -name '*.jar' | tr '\n' ':')" -d $work/out /src/src/beater/looks/*.java 2>&1 | grep -A3 error && exit 1
cp /src/resources/fabric.mod.json $work/out/
jar cf /tmp/run/mods/beater-looks.jar -C $work/out .
rm -rf $work

cd /tmp/run
ln -s $jars mods/
# nothing to see or hear, and as little to load as there is
cat > options.txt <<O
renderDistance:2
simulationDistance:5
maxFps:30
mipmapLevels:0
soundCategory_master:0.0
onboardAccessibility:false
skipMultiplayerWarning:true
tutorialStep:none
narrator:0
O
export LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe LP_NUM_THREADS=1 XDG_RUNTIME_DIR=/tmp DISPLAY=:9
Xvfb :9 -screen 0 320x240x24 -nolisten tcp >/dev/null 2>&1 &
for _ in $(seq 50); do [ -e /tmp/.X11-unix/X9 ] && break; sleep 0.1; done
# no account: the name and the token are made up, and there is no network to ask anybody
java -Xms256m -Xmx1300m -XX:+UseSerialGC -XX:+UseCompactObjectHeaders -XX:TieredStopAtLevel=1 --enable-native-access=ALL-UNNAMED --sun-misc-unsafe-memory-access=allow \
  -Djava.awt.headless=true -Dbeater.out=/out -Dfabric.log.disableAnsi=true -cp "$path" net.fabricmc.loader.impl.launch.knot.KnotClient \
  --username Player --version looks --gameDir /tmp/run --assetsDir /game/assets --assetIndex "$ASSETS" --uuid 00000000000000000000000000000000 --accessToken 0 --width 320 --height 240
echo "peak memory: $(($(cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo 0) / 1048576)) MB"
