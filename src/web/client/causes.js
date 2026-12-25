// "Name was slain by Zombie" -> what killed it
const CAUSES = [
  [/(?:slain|shot|killed|fireballed|pummeled|impaled|stung|skewered|blown up|obliterated|squashed|poked) (?:to death )?by (.+?)(?: using .*)?$/, (m) => m[1]],
  [/blew up/, () => 'Explosion'],
  [/was killed$/, () => 'Killed by command'],
  [/lava/, () => 'Lava'],
  [/fell|hit the ground|doomed to fall/, () => 'Fall'],
  [/drowned/, () => 'Drowning'],
  [/flames|burned|walked into fire/, () => 'Fire'],
  [/suffocated|squished/, () => 'Suffocation'],
  [/starved/, () => 'Starvation'],
  [/cactus|sweet berry/, () => 'Thorns'],
  [/out of the world/, () => 'The void']
]
function cause (message) {
  if (!message) return 'Unknown cause'
  for (const [pattern, name] of CAUSES) {
    const match = message.match(pattern)
    if (match) return name(match)
  }
  return message.replace(/^\S+ /, '')
}

module.exports = { cause }
