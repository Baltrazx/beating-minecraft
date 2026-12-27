// Reading and writing the few basic types mods put into their own packets.
const nbt = require('prismarine-nbt')

function reader (data, at = 0) {
  const r = {
    get at () { return at },
    get left () { return data.length - at },
    byte: () => data[at++],
    bool: () => data[at++] !== 0,
    varint () {
      let value = 0
      for (let shift = 0; ; shift += 7) {
        if (at >= data.length || shift > 28) throw new Error('bad number in a mod packet')
        const b = data[at++]
        value |= (b & 127) << shift
        if (b < 128) return value
      }
    },
    bytes: (n) => { at += n; return data.subarray(at - n, at) },
    string: () => r.bytes(r.varint()).toString('utf8'),
    uuid: () => r.bytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
    // a text of the game: NBT without a name
    component () {
      const { value, size } = nbt.protos.big.read(data, at, 'anonymousNbt')
      at += size
      return value
    }
  }
  return r
}

const uuid = (text) => Buffer.from(text.replaceAll('-', ''), 'hex')
function varint (n) {
  const out = []
  while (n > 127) { out.push((n & 127) | 128); n >>>= 7 }
  return Buffer.from([...out, n])
}
const string = (text) => {
  const body = Buffer.from(text, 'utf8')
  return Buffer.concat([varint(body.length), body])
}

module.exports = { reader, uuid, string, varint }
