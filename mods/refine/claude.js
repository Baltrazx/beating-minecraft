// The one place that asks Claude. Takes a question, gives back { answer, usage, ms }; another way
// to ask (the API, say) is another file with the same `ask`.
//
// What is asked about comes out of mods, so it may hold text meant for an AI. Claude therefore gets
// no tools, no MCP servers, no skills, no settings, hooks or memory, an empty folder and only the
// environment it needs. That this really was so is read from its first message, not assumed.
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const MODEL = process.env.REFINE_MODEL || 'sonnet'
const TIMEOUT = 180 * 1000
const OUTPUT = 12000 // tokens of one answer, thinking included
const BYTES = 4 << 20 // of everything it prints

const PASSED = ['HOME', 'PATH', 'CLAUDE_CONFIG_DIR'] // the login is in there; nothing about this project
const FLAGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--tools', '', '--strict-mcp-config',
  '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--no-chrome']

// an error that says nothing about the question: not installed, no login, no quota, too slow
class Unavailable extends Error {}

function ask ({ system, text, images = [], schema, model = MODEL, timeout = TIMEOUT, command = process.env.REFINE_CLAUDE || 'claude' }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'refine-'))
  const env = { LANG: 'C.UTF-8', CLAUDE_CODE_MAX_OUTPUT_TOKENS: `${OUTPUT}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
  for (const name of PASSED) if (process.env[name]) env[name] = process.env[name]
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...FLAGS, '--model', model, '--system-prompt', system, '--json-schema', JSON.stringify(schema)], { cwd: folder, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    let over = false
    const end = (error, value) => {
      if (over) return
      over = true
      clearTimeout(timer)
      try { process.kill(-child.pid, 'SIGKILL') } catch {}
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => end(new Unavailable(`no answer within ${timeout / 1000} s`)), timeout)
    let rest = ''
    let bytes = 0
    let checked = false
    let errors = ''
    const message = (line) => {
      let m
      try { m = JSON.parse(line) } catch { return }
      if (m.type === 'system' && m.subtype === 'init') {
        const tools = (m.tools ?? ['?']).filter((t) => t !== 'StructuredOutput') // how it hands over the JSON
        if (tools.length || m.mcp_servers?.length || m.skills?.length) return end(new Unavailable(`it has tools it must not have: ${[...tools, ...(m.mcp_servers ?? []).map((s) => s.name), ...(m.skills ?? [])].join(' ').slice(0, 200)}`))
        checked = true
      } else if (m.type === 'result') {
        if (!checked) return end(new Unavailable('it did not say which tools it has'))
        const usage = { input: (m.usage?.input_tokens ?? 0) + (m.usage?.cache_creation_input_tokens ?? 0) + (m.usage?.cache_read_input_tokens ?? 0), output: m.usage?.output_tokens ?? 0 }
        const done = { answer: m.structured_output, usage, ms: Date.now() - started, model: Object.keys(m.modelUsage ?? {})[0] ?? model }
        if (m.is_error) return end(new Unavailable(`${m.api_error_status ?? ''} ${m.result ?? m.subtype}`.trim().slice(0, 200)))
        // no schema-conforming answer: the question's fault, not the connection's
        end(null, done)
      }
    }
    child.stdout.on('data', (data) => {
      bytes += data.length
      if (bytes > BYTES) return end(new Unavailable('it prints too much'))
      rest += data
      const lines = rest.split('\n')
      rest = lines.pop()
      lines.forEach(message)
    })
    child.stderr.on('data', (data) => { errors = (errors + data).slice(-300) })
    child.on('error', (err) => end(new Unavailable(err.code === 'ENOENT' ? `${command} is not installed` : err.message)))
    child.on('close', (code) => {
      if (rest) message(rest)
      end(new Unavailable(`it ended with code ${code} ${errors.trim()}`.trim()))
    })
    child.stdin.on('error', () => {})
    const content = [...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: data.toString('base64') } })), { type: 'text', text }]
    child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`)
  }).finally(() => fs.rmSync(folder, { recursive: true, force: true }))
}

module.exports = { ask, Unavailable, MODEL }
