// Shared by the asset build and the mesher.
module.exports = {
  OPAQUE: 1, // full cube without holes: hides neighbours and casts ambient occlusion
  SELF_CULL: 2, // no faces between two blocks of the same kind
  WATER: 4,
  LAVA: 8,
  WATERLOGGED: 16,
  SOLID: 32, // the camera does not go into it
  LEAVES: 64, // of two touching leaf faces only one is drawn
  BODY: 128, // something is there to bump into (slabs, fences, lava): no place for a camera
  DOWN: 0,
  UP: 1,
  NORTH: 2,
  SOUTH: 3,
  WEST: 4,
  EAST: 5
}
