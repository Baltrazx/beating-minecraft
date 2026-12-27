// How a session, or one attempt at a goal, is broken off: an error that everything lets through.
class Abort extends Error {}
// ends one attempt at a goal, not the life: everything that lets an Abort through lets this through
class Stall extends Abort {}

const rethrowAbort = (ctx) => (err) => {
  if (err instanceof ctx.Abort) throw err
}

module.exports = { Abort, Stall, rethrowAbort }
