// Framing between a bot (publisher) and a viewer server: [u32 length][u8 kind][payload].
// JSON payloads are messages; chunk payloads are [u32 json length][json][binary parts].
// Data only ever flows from the bot to the server.
const JSON_FRAME = 0
const CHUNK_FRAME = 1

const header = (kind, length) => {
  const head = Buffer.allocUnsafe(5)
  head.writeUInt32LE(length + 1)
  head[4] = kind
  return head
}

function writeJson (socket, message) {
  const body = Buffer.from(JSON.stringify(message))
  socket.cork()
  socket.write(header(JSON_FRAME, body.length))
  socket.write(body)
  socket.uncork()
}

// meta.parts holds the byte length of every part
function writeChunk (socket, meta, parts) {
  meta.parts = parts.map((p) => p.length)
  const json = Buffer.from(JSON.stringify(meta))
  const size = Buffer.allocUnsafe(4)
  size.writeUInt32LE(json.length)
  socket.cork()
  socket.write(header(CHUNK_FRAME, 4 + json.length + meta.parts.reduce((a, b) => a + b, 0)))
  socket.write(size)
  socket.write(json)
  for (const part of parts) socket.write(part)
  socket.uncork()
}

// returns a function to feed with incoming data
function reader (onJson, onChunk) {
  let pending = []
  let have = 0
  let need = 4
  return (data) => {
    pending.push(data)
    have += data.length
    if (have < need) return
    let buffer = pending.length === 1 ? pending[0] : Buffer.concat(pending, have)
    for (;;) {
      if (buffer.length < 4) { need = 4; break }
      const length = buffer.readUInt32LE(0)
      if (length < 1 || length > 16 << 20) throw new Error('bad frame')
      if (buffer.length < 4 + length) { need = 4 + length; break }
      const kind = buffer[4]
      const body = buffer.subarray(5, 4 + length)
      buffer = buffer.subarray(4 + length)
      if (kind === JSON_FRAME) onJson(JSON.parse(body.toString()), body)
      else if (kind === CHUNK_FRAME) {
        const size = body.readUInt32LE(0)
        const meta = JSON.parse(body.subarray(4, 4 + size).toString())
        let at = 4 + size
        onChunk(meta, meta.parts.map((n) => body.subarray(at, (at += n))))
      }
    }
    pending = buffer.length ? [buffer] : []
    have = buffer.length
  }
}

module.exports = { writeJson, writeChunk, reader }
