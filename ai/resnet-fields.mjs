export const RESNET_FIELD_SIZES = Object.freeze([10, 15, 20]);
export const RESNET_MOVE_MS = 800;

// Scatter sequential IDs before feeding them to the arena's LCG.
// The odd multipliers and XOR shifts preserve unique 32-bit IDs.
export function resnetOpeningSeed(id) {
  let seed = id >>> 0;
  seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
  return (seed ^ (seed >>> 16)) >>> 0;
}
