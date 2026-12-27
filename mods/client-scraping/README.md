# Asking the real client how things look

One way to make `mod-looks.json`, which says how the blocks, mobs and items of mods look that their
files do not describe. Nothing outside this folder knows how it works: only the format of that file
(`mods/README.md`) and this call. The folder can be deleted or replaced by another way.

```
node mods/client-scraping <server folder> [--again | --auto]
```

Takes about 80 s and up to 1.1 GB of memory (at most 1.8 GB, and it only starts if 2 GB more are free),
once per set of mods. The viewer server starts it by itself (`--auto`) when a bot is on a server with mods it
does not know yet, after it has built the ordinary pictures; then it builds them once more. By hand: this
call, and the next bot that joins makes the viewer build its pictures again.

- One at a time on the whole machine. The lock is held by a small process that ends with its caller,
  and only one container can have the name `mod-client-run`. Whoever comes second waits.
- `--auto` also needs a machine that is less than 60 % busy, and leaves mods alone it failed with before.
  Those are noted in `mod-looks.failed.json` beside the mods, with the end of the game's log. Delete the
  file, or start it by hand, to try again; other mods are a new try anyway.
- Lowest priority, at most two processors, 1.8 GB and four minutes. The container removes itself, also if the caller is
  killed. Files and the image are fetched the first time they are needed.
- Exit codes: 0 done or nothing to do, 75 later (no room, another one is running, the mods changed
  meanwhile), 69 docker or the files cannot be had, 1 failed.

1. `fetch.js` loads the client, its libraries and pictures from Mojang into `data/client-scraping/`
   (114 MB, no sounds), checked against the hashes Mojang gives.
2. `Dockerfile` is the image `mod-client`: Java, a display in memory and OpenGL without a graphics card.
3. `inside.sh` runs in the container: compiles our small client mod and starts the game with the mods.
   No network, no account (name and token are made up), nothing of this machine but the jars to read
   and one folder to write.
4. `src/` is that mod. When the game has loaded everything it asks it for the finished models, writes
   them down in our format and ends the game. It has no code for single mods.

Not covered: what depends on the contents or neighbours of a block entity (cables show only their middle,
disk drives no disks, signs no text), layers a renderer puts on a mob (armour, held things), animation, and mobs that are
not drawn with a model. What failed is listed under `failed` in the file.

After a new version of the game `Looks.java` may need changes: it uses about 40 classes of the client,
which the compiler checks, and six private fields and methods by name.
