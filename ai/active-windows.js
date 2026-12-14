import { tacticalWindowSeeds } from '../bot/index.js';

const MAX_WINDOWS = 3;
const MAX_AREA_RATIO = 0.75;

export function coversCell(window, index, width) {
  const x = index % width;
  const y = Math.floor(index / width);
  return x >= window.left && x < window.right && y >= window.top && y < window.bottom;
}

export function planActiveWindows(request) {
  const { width, height } = request.field;
  const full = { left: 0, top: 0, right: width, bottom: height };
  const tileWidth = Math.min(width, 40, Math.max(16, Math.ceil(width * 0.4)));
  const tileHeight = Math.min(height, 40, Math.max(16, Math.ceil(height * 0.4)));
  const areaBudget = width * height * MAX_AREA_RATIO;
  const fullBoard = [{ ...full, core: full }];
  if (tileWidth * tileHeight > areaBudget) return fullBoard;
  const { tactical, quiet } = tacticalWindowSeeds(request);
  const haloX = Math.min(8, Math.floor(tileWidth / 4));
  const haloY = Math.min(8, Math.floor(tileHeight / 4));
  const windows = [];
  let area = 0;

  function add(index) {
    if (index < 0 || windows.some(({ core }) => coversCell(core, index, width))) return true;
    if (windows.length >= MAX_WINDOWS) return false;
    // Keep the stride-2 grid aligned to the full board.
    const align = (center, size, tile) =>
      Math.max(0, 2 * Math.floor(Math.min(size - tile, center - tile / 2) / 2));
    const left = align(index % width, width, tileWidth);
    const top = align(Math.floor(index / width), height, tileHeight);
    const right = left + tileWidth >= width - 1 ? width : left + tileWidth;
    const bottom = top + tileHeight >= height - 1 ? height : top + tileHeight;
    const tileArea = (right - left) * (bottom - top);
    if (area + tileArea > areaBudget) return false;
    windows.push({
      left, top, right, bottom,
      core: {
        left: left === 0 ? left : left + haloX,
        top: top === 0 ? top : top + haloY,
        right: right === width ? right : right - haloX,
        bottom: bottom === height ? bottom : bottom - haloY,
      },
    });
    area += tileArea;
    return true;
  }

  if (!tactical.every(add) || !add(quiet)) return fullBoard;
  if (request.last && !add(request.last[1] * width + request.last[0])) return fullBoard;
  return windows.length ? windows : fullBoard;
}
