// Waystones from start to end on the server of dev/modded-server.sh, with a bot that is an operator there:
//   dev/modded-server.sh start && node dev/waystones.js
process.env.MODS ||= require('path').join(__dirname, '..', 'data', 'modded-server')
process.env.DATA_DIR ||= require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'modbot-'))
const assert = require('assert')
const { Vec3 } = require('vec3')
const mods = require('../mods')
mods.install('26.1', { folder: require('../shared/config').mods })
const { attach, openWindow } = mods
const goals = require('../pathfinder/goals')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const bot = require('mineflayer').createBot({ host: '127.0.0.1', port: Number(process.env.MOD_PORT || 25620), username: 'Beater', version: '26.1', auth: 'offline' })
attach(bot)
const errors = []
bot.on('error', (err) => errors.push(err.message))
bot.on('kicked', (reason) => { console.error('kicked', JSON.stringify(reason)); process.exit(1) })
setTimeout(() => { console.error('took too long'); process.exit(1) }, 55000).unref()

const names = () => bot.inventory.items().map((i) => i.name)
const command = async (...list) => { for (const c of list) { bot.chat(`/${c}`); await sleep(120) } await sleep(400) }
const step = async (name, run) => { const t = Date.now(); await run(); console.log(`ok  ${name} (${Date.now() - t} ms)`) }
const close = async () => { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); await sleep(250) }

async function place (x) {
  await bot.equip(bot.inventory.items().find((i) => i.name === 'waystones:andesite_waystone'), 'hand')
  await bot.placeBlock(bot.blockAt(new Vec3(x, -61, 400)), new Vec3(0, 1, 0))
  await sleep(500)
  assert.equal(bot.blockAt(new Vec3(x, -59, 400)).getProperties().half, 'upper', 'both halves are there')
}

bot.once('spawn', async () => {
  try {
    await bot.waitForChunksToLoad()
    bot.loadPlugin(require('../pathfinder/plugin').plugin)
    bot.loadPlugin(require('../bot/fixes/sight'))
    bot.loadPlugin(require('../bot/skills/fighting/combat').armed)
    require('../bot/context').createContext(bot)
    await command('gamemode survival', 'clear Beater', 'tp Beater 0 -60 400', 'waystones reset Beater')
    await sleep(600)
    await command('fill -6 -60 394 40 -55 406 air', 'setblock 2 -60 402 crafting_table', 'give Beater stone_bricks 12', 'give Beater waystones:warp_stone 2', 'xp set Beater 30 levels')

    await step('craft two waystones from the recipe of the mod', async () => {
      const table = bot.blockAt(new Vec3(2, -60, 402))
      for (let n = 0; n < 2; n++) { // one at a time: mineflayer clicks on before the server has cleared the grid
        const [recipe] = bot.recipesFor(bot.registry.itemsByName['waystones:andesite_waystone'].id, null, 1, table)
        assert(recipe, `no recipe with ${names()}`)
        await bot.craft(recipe, 1, table)
        await sleep(300)
      }
      assert.equal(bot.inventory.count(bot.registry.itemsByName['waystones:andesite_waystone'].id, null), 2)
    })
    await step('place one, its settings open, give it a name', async () => {
      await place(3)
      assert.equal(bot.mods.window?.type, 'waystones:waystone')
      bot.mods.adapter(bot.mods.window.type).rename(bot.mods, 'Test home')
      await close()
    })
    await step('walk 30 blocks and place the other', async () => {
      await bot.pathfinder.goto(new goals.GoalBlock(30, -60, 400))
      await place(33)
      bot.mods.adapter(bot.mods.window.type).rename(bot.mods, 'Test away')
      await close()
    })
    await step('open it: both in the list', async () => {
      await openWindow(bot, bot.blockAt(new Vec3(33, -60, 400)))
      const list = bot.mods.entries()
      assert(list.find((e) => e.label === 'Test away').here)
      assert(list.find((e) => e.label === 'Test home'))
    })
    await step('travel home', async () => {
      bot.mods.choose('Test home')
      for (let n = 0; n < 40 && bot.entity.position.x > 10; n++) await sleep(50)
      assert(bot.entity.position.distanceTo(new Vec3(3.5, -60, 400.5)) < 4, `is at ${bot.entity.position}`)
    })
    await step('an item with data of the mod does not hide the ones after it', async () => {
      await command('clear Beater', 'give Beater waystones:blank_scroll', 'give Beater waystones:warp_scroll 3', 'give Beater apple 5')
      await bot.equip(bot.registry.itemsByName['waystones:blank_scroll'].id, 'hand')
      await bot.activateBlock(bot.blockAt(new Vec3(3, -60, 400)))
      await sleep(600)
      await close()
      // the whole inventory once more, as at a respawn
      await command('item replace entity Beater hotbar.8 with bread')
      assert(names().includes('waystones:bound_scroll'), names().join())
      assert(names().includes('apple') && names().includes('bread'), names().join())
    })
    await command('fill -6 -60 394 40 -55 406 air', 'kill @e[type=item]', 'clear Beater')
    assert.deepEqual(errors, [])
    console.log('all ok')
    bot.quit()
    setTimeout(() => process.exit(0), 200)
  } catch (err) {
    console.error(err)
    process.exit(1)
  }
})
