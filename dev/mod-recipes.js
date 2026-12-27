// Tries one recipe of every type that mods added, with a bot that is an operator on the server of
// dev/mc-test.sh:   MODS=<folder> node dev/mod-recipes.js [part/of] [power source block]
// TYPES=<pattern> and RECIPES=<pattern> try only some. Puts the device down, gives the bot what the recipe says and lets bot.mods.make do the rest.
process.env.MODS ||= require('path').join(__dirname, '..', 'data', 'mc-test')
const { Vec3 } = require('vec3')
const mods = require('../mods')
const { data } = mods.install('26.1', { folder: require('../shared/config').mods })

const [part, of] = (process.argv[2] ?? '1/1').split('/').map(Number)
const source = process.argv[3]
const name = process.env.BOT || 'Beater'
const X = Number(process.env.X || 1000 + 100 * part)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const { recipes, types } = data.making
const work = Object.entries(types).filter(([type]) => !type.startsWith('minecraft:') && new RegExp(process.env.TYPES || '').test(type)).filter((_, i) => i % of === part - 1)

const bot = require('mineflayer').createBot({ host: process.env.MC_HOST || '172.18.0.1', port: Number(process.env.MC_PORT || 25630), username: name, version: '26.1', auth: 'offline' })
mods.attach(bot)
bot.on('error', (err) => console.log(`error ${err.message}`))
bot.on('kicked', (why) => { console.log('kicked', JSON.stringify(why).slice(0, 300)); process.exit(1) })
const command = async (...all) => { for (const c of all) { bot.chat(`/${c}`); await sleep(100) } }

bot.once('spawn', async () => {
  await command(`gamemode survival ${name}`, `tp ${name} ${X}.5 -60 0.5`)
  await sleep(1500)
  await bot.waitForChunksToLoad()
  await sleep(500)
  const full = (id) => { const n = bot.registry.items[id].name; return n.includes(':') ? n : `minecraft:${n}` }
  for (const [i, [type, about]] of work.entries()) {
    // the best known and quickest one
    const known = recipes.filter((r) => r.type === type && r.read !== 'no' && new RegExp(process.env.RECIPES || '').test(r.id)).sort((a, b) => (a.read !== 'full') - (b.read !== 'full') || (a.time ?? 0) - (b.time ?? 0))
    const say = (result, more = '') => console.log(`${type} | ${about.full}/${about.partly}/${about.no} | ${result} | ${more}`)
    if (!known.length) { say('not tried', `nothing to go by: ${recipes.find((r) => r.type === type)?.why}`); continue }
    if (!about.devices.length) { say('not tried', 'no device known'); continue }
    const [r] = known
    const z = i * 6
    const at = [X + 2, -60, z]
    const device = about.devices[0]
    await command(`clear ${name}`, `tp ${name} ${X}.5 -60 ${z}.5`)
    await sleep(700)
    await command(`fill ${X + 1} -60 ${z - 2} ${X + 4} -58 ${z + 2} air`, `setblock ${at.join(' ')} ${device}`)
    if (source) await command(`setblock ${X + 2} -60 ${z + 1} ${source}`, `setblock ${X + 2} -59 ${z} ${source}`)
    for (const x of r.ingredients) await command(`give ${name} ${full(x.items[0])} ${x.count ?? 1}`)
    if (r.container) await command(`give ${name} ${full(r.container[0])}`)
    if (r.tool) await command(`give ${name} ${full(r.tool[0])}`)
    await command(`give ${name} coal 8`)
    await sleep(source ? 3000 : 700)
    try {
      const made = await bot.mods.make(r.results[0].item, { block: bot.blockAt(new Vec3(...at)), timeout: 30000 })
      say('made', `${made.count} ${made.item} of ${made.recipe}, slots by ${made.slots?.how.inputs ?? 'hand'}, ${Math.round(made.ms / 1000)} s`)
    } catch (err) { say(err.reason ?? 'ERROR', `${r.id}: ${err.reason ? err.message : err.stack}`) }
  }
  bot.quit()
  setTimeout(process.exit, 300)
})
