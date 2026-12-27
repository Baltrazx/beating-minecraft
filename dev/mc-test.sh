#!/bin/bash
# The server "mc-test" in the panel, for trying mods: 172.18.0.1:25630, only reachable from this
# machine. Nothing on it is kept, it may be reset at any time.
#   dev/mc-test.sh start | stop | reset | log [lines] | add <jar>...
# reset stops it, deletes the world and starts it again. Mods and settings stay.
# add puts mods on it, they are there from the next start on.
# The server's own folder is readable only for root, so every start copies what mods/ needs
# (mod-data.json and mods/) to data/mc-test: that is the folder to give to the bot.
set -euo pipefail
uuid=258e2493-1488-4cb3-8d29-9a0d8b9c46b4
files=/var/lib/pelican/volumes/$uuid
copy=$(dirname "$(readlink -f "$0")")/../data/mc-test

running() { [ -n "$(docker ps -q --filter "name=^$uuid$")" ]; }

copy_out() {
  # The companion mod writes the file shortly after "Done"; the numbers in it change with every start.
  local size='' last=none
  for _ in $(seq 20); do
    size=$(sudo -n stat -c %s "$files/mod-data.json" 2>/dev/null || true)
    [ -n "$size" ] && [ "$size" = "$last" ] && break
    last=$size; sleep 1
  done
  mkdir -p "$copy"; rm -rf "$copy/mods" "$copy/mod-data.json" # what is known of the looks stays
  [ -n "$size" ] || { echo "no mod-data.json: beater-companion.jar is not in mods/, so bots cannot read the mods" >&2; return 0; }
  sudo -n tar -C "$files" -cf - mods mod-data.json | tar -C "$copy" -xf -
  # to build the companion against, only the first time
  [ -d "$copy/libraries" ] || sudo -n tar -C "$files" -cf - versions libraries | tar -C "$copy" -xf -
}

power() {
  sudo -n -u www-data env HOME=/tmp php <<PHP
<?php
require '/var/www/pelican/vendor/autoload.php';
\$app = require '/var/www/pelican/bootstrap/app.php';
\$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
\$server = App\Models\Server::where('uuid', '$uuid')->firstOrFail();
app(App\Repositories\Daemon\DaemonServerRepository::class)->setServer(\$server)->power('$1');
PHP
}

start() {
  running && { echo "already running"; return; }
  # The old log would look like a finished start, and old mod data does not fit the new one.
  sudo -n rm -f "$files/logs/latest.log" "$files/mod-data.json"
  power start
  for _ in $(seq 90); do
    sudo -n grep -q 'Done (' "$files/logs/latest.log" 2>/dev/null && { copy_out; echo "ready on 172.18.0.1:25630"; return; }
    sleep 1
  done
  echo "not ready after 90 s, see: dev/mc-test.sh log" >&2; return 1
}

stop() {
  running || { echo "already stopped"; return; }
  power stop
  for _ in $(seq 60); do running || { echo stopped; return; }; sleep 1; done
  echo "still running after 60 s" >&2; return 1
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  reset) stop; sudo -n rm -rf "$files/world"; start ;;
  log) sudo -n tail -n "${2:-60}" "$files/logs/latest.log" ;;
  add) shift; sudo -n install -o pelican -g pelican -m 644 "$@" "$files/mods/" ;;
  *) echo "usage: dev/mc-test.sh start|stop|reset|log [lines]|add <jar>..." >&2; exit 2 ;;
esac
