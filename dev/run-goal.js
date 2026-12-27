// Run a single goal with a second bot, for development on a test server:
//   MC_PORT=25570 node dev/run-goal.js nether
// Uses its own memory file and no dashboard.
process.env.MC_USERNAME ||= 'Tester'
process.env.DATA_DIR ||= require('path').join(__dirname, '..', 'data', 'test')

const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')
const config = require('../shared/config')
const goals = require('../bot/goals')
const { createContext } = require('../bot/context')
const survival = require('../bot/skills/surviving/reflexes')

const goal = goals.find((g) => g.id === process.argv[2])
if (!goal) {
  console.log(`Goals: ${goals.map((g) => g.id).join(', ')}`)
  process.exit(1)
}

const bot = mineflayer.createBot({ host: config.host, port: config.port, username: config.username, version: config.version, auth: config.auth })
const ownPath = require('../pathfinder/plugin')
bot.loadPlugin(ownPath.enabled() ? ownPath.plugin : pathfinder)
// the same additions to the bot as in session.js
bot.loadPlugin(require('../bot/fixes/sight'))
bot.loadPlugin(require('../bot/skills/fighting/combat').armed)
require('../bot/skills/moving/boat').trackVehicle(bot)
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
