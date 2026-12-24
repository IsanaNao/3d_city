import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Areas are a centre (the world origin) and a lon/lat box. Grow the box, or add
// another key, then rerun `npm run pipeline -- --area=<id>`.
export const AREAS = {
  bund: {
    name: '外滩 · 陆家嘴',
    description: '黄浦江两岸：外白渡桥至南浦大桥与杨浦大桥，外滩万国建筑与陆家嘴天际线',
    // Origin stays put so growing the box does not slide existing landmarks.
    // North: White Magnolia and, if the fetch reaches it, Yangpu Bridge.
    // South: Nanpu Bridge and its Puxi spiral. West: the Bund historic row
    // and the Yan'an viaduct. East: the Pudong bank through Lujiazui.
    origin: [121.4978, 31.239],
    bbox: {
      south: 31.1985,
      west: 121.4685,
      north: 31.2665,
      east: 121.5565,
    },
    terrainStep: 8,
  },
};

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { area: 'bund', areaGiven: false, force: false, bbox: null };
  for (const arg of argv) {
    if (arg.startsWith('--area=')) { out.area = arg.slice(7); out.areaGiven = true; }
    else if (arg === '--force') out.force = true;
    else if (arg.startsWith('--bbox=')) out.bbox = parseBbox(arg.slice(7));
  }
  // A box of its own is its own area: it used to keep the id "bund", so it
  // overwrote the Bund's tiles and was answered from the Bund's cached download.
  if (out.bbox && !out.areaGiven) out.area = 'custom';
  if (!/^[\w-]+$/.test(out.area)) throw new Error(`--area must be letters, digits, - or _ (got "${out.area}")`);
  return out;
}

export function parseBbox(text) {
  const parts = String(text).split(',').map((s) => Number(s.trim()));
  const [south, west, north, east] = parts;
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error('--bbox expects four numbers: south,west,north,east');
  }
  if (south < -85 || north > 85 || west < -180 || east > 180) throw new Error('--bbox is outside the map');
  if (south >= north) throw new Error(`--bbox: south ${south} must be below north ${north} (the order is south,west,north,east)`);
  if (west >= east) throw new Error(`--bbox: west ${west} must be left of east ${east} (the order is south,west,north,east)`);
  if (north - south > 0.5 || east - west > 0.5) {
    throw new Error('--bbox is larger than half a degree a side; a city centre that size is too much for one Overpass query and the browser');
  }
  return { south, west, north, east };
}

// The box the raw data was downloaded for. A cache for another box (the
// area grew, or --bbox changed) is downloaded again instead of reused.
export function rawBbox(rawDir) {
  return rawRecord(rawDir)?.bbox || null;
}

// null for downloads from before the record existed.
export function rawRecord(rawDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(rawDir, 'area.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function sameBbox(a, b) {
  return !!a && !!b && ['south', 'west', 'north', 'east'].every((k) => Math.abs(a[k] - b[k]) < 1e-9);
}

// `preferRaw`: without --bbox, take the box the raw data was downloaded for,
// so `npm run compile -- --area=custom` recompiles what is on disk.
export function resolveArea(argv = process.argv.slice(2), { preferRaw = false } = {}) {
  const args = parseArgs(argv);
  const base = AREAS[args.area];
  const rawDir = path.join(ROOT, 'data/raw', args.area);
  if (preferRaw && !args.bbox) args.bbox = rawBbox(rawDir);
  if (!base && !args.bbox) {
    throw new Error(`unknown area "${args.area}" (known: ${Object.keys(AREAS).join(', ')})`);
  }
  const bbox = args.bbox || base.bbox;
  // A named area keeps its origin while its box grows; a box elsewhere is
  // centred on itself rather than kilometres away from the Bund.
  const inside = base && base.origin[0] > bbox.west && base.origin[0] < bbox.east
    && base.origin[1] > bbox.south && base.origin[1] < bbox.north;
  const origin = inside ? base.origin : [(bbox.west + bbox.east) / 2, (bbox.south + bbox.north) / 2];
  return {
    id: args.area,
    name: base?.name || (args.area === 'custom' ? '自定义范围' : args.area),
    description: base?.description || '',
    bbox,
    origin,
    terrainStep: base?.terrainStep || 16,
    view: base?.view || null,
    force: args.force,
    custom: !base || !!args.bbox,
    rawDir,
    outDir: path.join(ROOT, 'public/tiles', args.area),
    tilesRoot: path.join(ROOT, 'public/tiles'),
    root: ROOT,
  };
}
