// Run a single goal with a second bot, for development on a test server:
//   MC_PORT=25570 node scripts/goal.js nether
// Uses its own memory file and no dashboard.
process.env.MC_USERNAME ||= 'Tester'
process.env.DATA_DIR ||= require('path').join(__dirname, '..', 'data', 'test')

const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')
const config = require('../src/config')
const goals = require('../src/goals')
const { createContext } = require('../src/skills/context')
const survival = require('../src/skills/survival')

const goal = goals.find((g) => g.id === process.argv[2])
if (!goal) {
  console.log(`Ziele: ${goals.map((g) => g.id).join(', ')}`)
  process.exit(1)
}

const bot = mineflayer.createBot({ host: config.host, port: config.port, username: config.username, version: config.version, auth: config.auth })
bot.loadPlugin(pathfinder)
bot.once('spawn', async () => {
  await bot.waitForChunksToLoad()
  const ctx = createContext(bot)
  survival.install(ctx)
  bot.once('death', () => { ctx.aborted = 'death' })
  // time to set up the scenario with server commands
  await ctx.sleep(Number(process.env.WAIT || 8000))
  try {
    await goal.run(ctx)
    console.log(`RESULT: ${goal.id} ${goal.done(ctx) ? 'done' : 'not done'}`)
  } catch (err) {
    console.log(`RESULT: error: ${err.stack}`)
  }
  bot.quit()
  process.exit(0)
})
