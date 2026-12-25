const path = require('path')
const express = require('express')
const { WorldView } = require('prismarine-viewer/viewer/lib/worldView')
const config = require('../config')
const log = require('../brain/log')
const planner = require('../brain/planner')
const containers = require('../brain/containers')
const history = require('../brain/history')
const { nether, weakSpots } = require('./insights')
const { info, stats } = require('./info')

const MAX_VIEWERS = 20
const viewerPublic = path.join(path.dirname(require.resolve('prismarine-viewer/package.json')), 'public')

// Read-only dashboard: the server only ever sends, it accepts no input from visitors.
module.exports = (session) => {
  const app = express()
  const http = require('http').createServer(app)
  // chunks are large and repetitive, compression saves most of the traffic
  const io = require('socket.io')(http, { maxHttpBufferSize: 1024, perMessageDeflate: { threshold: 1024 } })

  app.use(express.static(config.distDir))
  app.use(express.static(viewerPublic, { index: false, maxAge: '1d' }))

  // past runs, to look at only
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  app.get('/api/history', (req, res) => res.json(history.list()))
  app.get('/api/insights', (req, res) => res.json({ weakSpots: weakSpots() }))
  app.get('/api/run/current', (req, res) => res.json(history.current()))
  app.get('/api/run/:id', (req, res) => {
    const run = history.run(Number(req.params.id))
    if (run) res.json(run)
    else res.status(404).json(null)
  })

  const state = () => {
    const bot = session.bot
    const server = { resetting: resetting(), world: stats.world }
    if (!bot?.entity) return { online: false, ...server, goals: planner.status.goals }
    const slot = (i) => history.slot(bot, i)
    return {
      online: true,
      ...server,
      name: bot.username,
      health: bot.health,
      food: bot.food,
      xp: bot.experience?.level,
      xpProgress: bot.experience?.progress,
      pos: bot.entity.position,
      dimension: bot.game.dimension,
      ...history.inventory(bot),
      nether: nether(bot),
      goals: planner.status.goals,
      containers: containers.list(bot).map((c) => ({
        ...c,
        input: c.input && slot(c.input),
        fuel: c.fuel && slot(c.fuel),
        fuelUsed: c.fuelUsed && slot(c.fuelUsed),
        output: c.output && slot(c.output),
        product: c.product && slot(c.product)
      }))
    }
  }

  setInterval(() => io.emit('state', state()), 500)
  // the best recorded run is read from disk, so only now and then
  let best = null
  let bestAt = 0
  const details = () => {
    if (Date.now() - bestAt > 10000) {
      best = history.best()
      bestAt = Date.now()
    }
    const record = history.current()
    return {
      stats: { ...stats, lastDeaths: undefined },
      now: session.bot?.entity ? info(session.bot) : null,
      run: { ...stats.run, splits: record?.id === stats.run.startedAt ? record.splits : {}, partial: !!record?.partial },
      best
    }
  }
  const visible = (entry) => ({ ...entry, text: history.clean(entry.text) })
  const resetting = () => session.resetting && { ...session.resetting, text: history.clean(session.resetting.text) }
  setInterval(() => io.engine.clientsCount && io.emit('info', details()), 2000)
  log.on('entry', (entry) => io.emit('thought', visible(entry)))

  const detach = (socket) => {
    socket.data.detach?.()
    socket.data.detach = null
  }

  const attach = (socket) => {
    const bot = session.bot
    // a plain respawn keeps the view; sending it all again would make the browser rebuild the world
    const view = bot && `${bot.game?.dimension}`
    if (socket.data.detach && socket.data.bot === bot && socket.data.view === view) return
    detach(socket)
    if (!bot?.entity) return
    Object.assign(socket.data, { bot, view })
    socket.emit('version', bot.version)
    // only hand out emit, so nothing sent by the browser reaches the world
    const worldView = new WorldView(bot.world, config.viewDistance, bot.entity.position, { emit: (e, d) => socket.emit(e, d), on: () => {} })
    worldView.init(bot.entity.position)
    worldView.listenToBot(bot)
    let last = 0
    const move = () => {
      if (Date.now() - last < 50) return
      last = Date.now()
      const { position, yaw, pitch } = bot.entity
      socket.emit('position', { pos: position, yaw, pitch })
      worldView.updatePosition(position)
    }
    move()
    bot.on('move', move)
    bot.on('forcedMove', move)
    socket.data.detach = () => {
      bot.removeListener('move', move)
      bot.removeListener('forcedMove', move)
      worldView.removeListenersFromBot(bot)
    }
  }

  // reattach after (re)spawn and dimension changes
  let spawnTimer = null
  session.on('spawn', () => {
    clearTimeout(spawnTimer)
    spawnTimer = setTimeout(() => io.sockets.sockets.forEach(attach), 1500)
  })
  session.on('end', () => io.sockets.sockets.forEach(detach))

  io.on('connection', (socket) => {
    if (io.engine.clientsCount > MAX_VIEWERS) return socket.disconnect(true)
    socket.emit('thoughts', log.entries.map(visible))
    socket.emit('state', state())
    socket.emit('info', details())
    attach(socket)
    socket.on('disconnect', () => socket.data.detach?.())
  })

  http.listen(config.webPort, config.webHost, () => console.log(`Dashboard auf http://${config.webHost}:${config.webPort}`))
}
