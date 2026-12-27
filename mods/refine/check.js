// Small checks for answers. Each throws with a text Claude can use for its second try.
const wrong = (text) => { throw new Error(text) }

// Words for the page and nothing else: no addresses, links, code or whole sentences
function words (value, what, max = 32) {
  if (typeof value !== 'string' || !value.trim()) wrong(`${what} must be a short text`)
  if (value.length > max) wrong(`${what} has ${value.length} characters, at most ${max}`)
  if (!/^[A-Za-z0-9][A-Za-z0-9 ,.'()%/+&-]*$/.test(value) || /www\.|\.[a-z]{2,}|\/\/|[A-Za-z0-9]{21}/.test(value)) wrong(`${what} must be plain English words`)
  return value.trim()
}
function integer (value, what, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) wrong(`${what} must be a whole number from ${min} to ${max}, not ${value}`)
  return value
}
const oneOf = (value, all, what) => all.includes(value) ? value : wrong(`${what} must be one of ${all.join(', ')}`)
const list = (value, what, max) => Array.isArray(value) && value.length <= max ? value : wrong(`${what} must be a list of at most ${max}`)

module.exports = { wrong, words, integer, oneOf, list }
