// The entrance for the tools in dev/. The live bot is started by start.js.
// Loaded only when asked for: these files read the game's data and the bot's memory at once, and
// mods.install() and DATA_DIR have to be there before that.
module.exports = {
  get context () { return require('./context') },
  get goals () { return require('./goals') }
}
