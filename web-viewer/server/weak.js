// What the bot was stuck on longest, from the summary of bot/brain/stall.js.

module.exports = (summary) => {
  const causes = summary?.causes ?? []
  return (summary?.goals ?? []).slice(0, 8).map((g) => {
    // the causes come longest first
    const main = causes.find((c) => c.goal === g.goal)
    return {
      label: String(g.title ?? g.goal),
      detail: main ? main.cause : null,
      seconds: Math.round(g.seconds) || 0,
      stalls: g.stalls || 0,
      failures: g.failures || 0
    }
  })
}
