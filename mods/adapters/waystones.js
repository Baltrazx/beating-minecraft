// What the general part cannot know about Waystones: which of the menu's data are the rows of its
// list, and the packets its buttons send.
const { uuid, string, varint } = require('../connection/packet-buffer')

const VISIBILITY = ['ACTIVATION', 'GLOBAL', 'SHARD_ONLY', 'SHARESTONES', 'TEAM'] // the numbers in the packet

// a waystone comes wrapped in what the player knows about it
const inner = (w) => { while (w.backingWaystone) w = w.backingWaystone; return w }

const selection = {
  entries ({ data }) {
    const from = data.fromWaystone && inner(data.fromWaystone).waystoneUid
    return (data.waystones ?? []).map(inner).map((w) => ({
      id: w.waystoneUid,
      label: w.name || 'Unnamed waystone',
      detail: `${w.pos.join(' ')}${w.dimension === data.fromWaystone?.dimension || w.dimension === 'minecraft:overworld' ? '' : `, ${w.dimension.replace(/^minecraft:/, '').replaceAll('_', ' ')}`}`,
      here: w.waystoneUid === from,
      pos: w.pos,
      dimension: w.dimension
    }))
  },
  choose: (mods, entry) => mods.send('waystones:select_waystone', uuid(entry.id))
}

const settings = {
  entries ({ data }) {
    const w = inner(data.waystone)
    return [{ label: 'Name', detail: w.name || '(none yet)' }, { label: 'Visibility', detail: w.visibility.toLowerCase() }]
  },
  rename (mods, name) {
    const w = inner(mods.window.data.waystone)
    mods.send('waystones:edit_waystone', Buffer.concat([uuid(w.waystoneUid), string(name), varint(VISIBILITY.indexOf(w.visibility))]))
  }
}

module.exports = {
  waystone: settings,
  ...Object.fromEntries(['waystone_selection', 'warp_scroll_selection', 'portal_scroll_selection', 'warp_stone_selection', 'portstone_selection', 'inventory_selection', 'admin_selection', 'sharestone_selection'].map((name) => [name, selection]))
}
