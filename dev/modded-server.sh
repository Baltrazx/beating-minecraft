#!/bin/sh
# The small modded server for trying things out: its own container, memory limit and world, only
# reachable from this machine. It has nothing to do with the servers in the panel.
#   dev/modded-server.sh start|stop|restart|log [folder]
set -eu
folder=$(cd "${2:-$(dirname "$0")/../data/modded-server}" && pwd)
name=mod-trial
image=${JDK_IMAGE:-ghcr.io/pelican-eggs/yolks:java_25}
stop () { docker rm -f "$(docker stop -t 15 $name 2>/dev/null)" >/dev/null 2>&1 || true; }
start () {
  # one that was stopped from outside is still there under its name
  [ "$(docker inspect -f '{{.State.Running}}' $name 2>/dev/null)" = false ] && docker rm $name >/dev/null
  docker run -d --name $name --user "$(id -u):$(id -g)" --memory 1400m --memory-swap 1400m --cpus 2 -p 127.0.0.1:25620:25620 \
    -v "$folder:/home/container" -w /home/container -i --entrypoint java "$image" \
    -Xms256M -Xmx800M -XX:+UseSerialGC -jar server.jar nogui >/dev/null
  for _ in $(seq 60); do # a new container has a new log
    docker logs $name 2>&1 | grep -q 'Done (' && { echo "modded server is up on 127.0.0.1:25620"; return; }
    docker inspect -f '{{.State.Running}}' $name | grep -q true || break
    sleep 1
  done
  docker logs --tail 30 $name; exit 1
}
case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  log) docker logs --tail 60 $name ;;
  *) sed -n 2,4p "$0"; exit 1 ;;
esac
