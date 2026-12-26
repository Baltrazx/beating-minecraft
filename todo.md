# Todo

New ideas are only built after "go implement". Open items below were started on 2026-12-25.

## Survival and combat
- [ ] Bed: build one, sleep at night, set the spawn point
- [ ] Be more "locked in" at night (alert, fight and react better)
- [ ] Hit properly: wait for the attack cooldown, jump for critical hits, keep distance
- [ ] Torches to light up work areas and caves (sparingly, not one every 2 blocks)
- [ ] Watch durability: replace tools and armor before they break
- [ ] Knock ghast fireballs back
- [ ] Learn from deaths: remember dangerous places and avoid them

## Progress
- [ ] Loot village and structure chests found on the way
- [ ] Boat for crossing water
- [ ] Ender pearls: 2-block-high roof or trap endermen in a boat
- [ ] First-person commentary with reasoning ("I need 4 more food, then I can go mining for iron")

## Dashboard (mc.baltraz.dev)
- [ ] Redesign: a really good, Minecraft-style look
- [ ] Death log: cause, place, what the bot was doing
- [ ] Map with the walked path, marking portal, fortress and deaths
- [ ] Timeline per run, compared with the best run
- [ ] Browse past runs (those that got further than roughly the food stage): inventory, how and why the bot died, etc.
- [ ] Speedrun timer with splits per stage against the best run

## Started with the second "go implement" (2026-12-25)
- [ ] Collect more blaze rods and ender pearls than strictly needed
- [ ] Checklist before entering the portal (gold boots, shield, pickaxes, food, blocks)
- [ ] Bed next to the portal
- [ ] Blaze fight: use the shield (blocks fireball damage and fire), strike in the pause between volleys, cover against blazes from the side or behind
- [ ] Eat safely: only behind cover or between volleys, never with the shield down in front of blazes
- [ ] Remember the fortress and go straight back after a death
- [ ] Always sneak while building bridges
- [ ] Dashboard: Nether panel (blaze rods x/7, pearls, distance to the fortress)
- [ ] Dashboard: statistics of death causes
- [ ] Recover on its own when stuck for 10 minutes
- [ ] Record and show what it struggles with longest
- [ ] Recognise a hopeless world and get a new one right away
- Turning back in time: current rules should be enough, adjust if they are not

## Web viewer (review of 2026-12-25; the approved items are done, the open ones wait for "go implement")
Free camera:
- [x] F toggles the free camera between the current mode (drag to turn) and in-game mouse look (pointer lock, turn endlessly; WASD along the view, Space/Shift up/down, wheel changes speed, Esc releases). No Ctrl for sprint: Ctrl+W closes the tab.
- [x] Follow option: the free camera moves along with the bot (today it stays behind when the bot walks or respawns).
- [x] Keep the camera position after a reconnect or a render distance change (it jumps back today).

Defects (found by reading the code, not reproduced in a browser):
- [x] Mobs and items disappear more than 56 blocks from the camera, so zooming out in free camera hides them all.
- [ ] Rebuilding an entity (sheared sheep, changed item stack) never frees its old geometry and name tag texture.
- [ ] Dashboard: Ctrl+1/2/3 (browser tab switching) also switches the camera.
- [ ] Dashboard on a phone: free camera has no fly buttons (the arena page has them).
- [x] Only loaded chunks around the bot exist, so flying far away shows emptiness: keep flying within that area or say so on screen.
- [x] Sprint-jumping bots looked jerky (playback ran out of data, camera lagged the model in jumps).
- [x] The bot was often shown sitting although it was not riding (viewer side; the stale value in bot code is not fixed).

Ideas:
- [x] Show the chest / crafting table / villager window the bot has open (only furnaces today).
- [x] ~~Particles: block break, explosions, portal.~~ Not wanted (2026-12-26).
- [x] Sun, moon, stars, clouds, rain.
- [x] Player skins and better boats (boats, chest boats, bamboo raft).
- [ ] Sign text, banner patterns, paintings and item frames.
- [x] ~~Sound, off by default.~~ Not wanted (2026-12-26), particles neither.
- [ ] Arena tile: deaths and run time per bot.

## Dashboard redesign (built)

- [x] Controls tab: every switch with explanation and key; no switch bar over the 3D view; slider shows 2, 12 and the chosen value.
- [x] Remove the Map tab, the path map in run reports and the Nether panel.
- [x] Replay of the last 20 s before a death, from the death log (needs recording on the server).
- [x] Chart under Stats: stage reached per run.
- [x] Cinematic camera (key 4), must not end up inside blocks.
- [x] Viewer mode that hides the whole interface (key H).
- [x] Pin on the current goal box: pinned, it stays visible in that mode.
- [x] No Hands switch: hands are always shown in 1st person.
- [x] Better "what the bot wants" box: what it is doing now and why, what the goal still needs (with counts), what comes next, the last few thoughts.

## End (only once the bot gets through the Nether without problems)
- [ ] Bow and 2-3 stacks of arrows, arrows through villager trading (fletcher)
- [ ] Reach the caged crystals (blocks, ladders)
- [ ] Ideas: beds against the dragon, water bucket MLG, carved pumpkin, golden apples

## Later
- [ ] Chest or base with spare gear
- [ ] Fire resistance through piglin bartering

## Not planned
- Repairing ruined portals
