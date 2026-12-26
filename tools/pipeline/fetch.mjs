import fs from 'node:fs';
import path from 'node:path';
import { encodeTerrain } from '../../src/shared/terrain.js';
import { rawRecord, resolveArea, sameBbox } from './config.mjs';
import { gridLayout, makeGrid, readTerrarium, sampleTerrarium, tileRange } from './dem.mjs';

const OVERPASS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const USER_AGENT = 'shanghai-3d-city/0.1 (educational compile; local use)';

const QUERIES = {
  buildings: (b) => `way["building"](${b});relation["building"](${b});way["building:part"](${b});relation["building:part"](${b});`,
  roads: (b) => `way["highway"](${b});node["highway"="traffic_signals"](${b});`,
  rails: (b) => `way["railway"](${b});`,
  land: (b) => `way["natural"="water"](${b});relation["natural"="water"](${b});way["waterway"="riverbank"](${b});relation["waterway"="riverbank"](${b});way["waterway"="river"](${b});way["leisure"~"^(park|garden|pitch|playground|plaza)$"](${b});relation["leisure"~"^(park|garden)$"](${b});way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|flowerbed)$"](${b});relation["landuse"~"^(grass|forest|meadow)$"](${b});way["natural"~"^(wood|scrub|wetland)$"](${b});way["man_made"="pier"](${b});way["place"="square"](${b});`,
};

// Hundreds of elevation requests go out one after another; one dropped
// connection or a 429/5xx used to throw away the whole download (and, for
// Terrarium, fall back to the much coarser Open-Meteo grid). A failed
// request is tried again after a pause; a 4xx other than 429 is not.
export async function fetchRetry(url, options = {}, {
  tries = 3, pause = 1500, timeout = 30000, read = (res) => res,
} = {}) {
  let last = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    let retryable = true;
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
      // Headers can arrive before a connection drops or the body times out.
      if (res.ok) return await read(res);
      retryable = res.status === 429 || res.status >= 500;
      await res.body?.cancel();
      last = new Error(`${String(url).split('?')[0]} returned ${res.status}`);
    } catch (error) {
      last = error;
    }
    if (!retryable) throw last;
    if (attempt < tries) await new Promise((resolve) => setTimeout(resolve, pause * attempt));
  }
  throw last;
}

function bboxString(bbox) {
  return `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
}

// Overpass reports a query that ran out of time or memory with HTTP 200 and
// whatever it had gathered so far; the error is only in `remark`. Taken as
// success, that compiled a city with blocks of buildings silently missing.
export function overpassProblem(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) return 'no elements in the answer';
  const remark = typeof json.remark === 'string' ? json.remark : '';
  if (/error|timed out|out of memory|abort/i.test(remark)) return remark.trim();
  return null;
}

async function postOverpass(endpoint, query) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: `data=${encodeURIComponent(query)}`,
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error(`${endpoint} returned ${res.status}`);
  const json = await res.json();
  const problem = overpassProblem(json);
  if (problem) throw new Error(`${endpoint} gave an incomplete answer: ${problem}`);
  return json;
}

// The public servers turn busy clients away for a while (429, 504). With
// every server tried once, one busy minute failed the whole download; the
// list is now tried a second time after a pause.
export async function overpass(query, { rounds = 2, pause = 20000 } = {}) {
  let last = null;
  for (let round = 0; round < rounds; round++) {
    if (round) {
      console.warn(`  every Overpass server failed; trying again in ${Math.round(pause / 1000)} s`);
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
    for (const endpoint of OVERPASS) {
      try {
        console.log(`  overpass ${endpoint}`);
        return await postOverpass(endpoint, query);
      } catch (error) {
        last = error;
        console.warn(`  failed: ${error.message}`);
      }
    }
  }
  throw last;
}

function writeJson(file, data) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
  fs.renameSync(`${file}.tmp`, file);
}

const partPath = (area, name) => path.join(area.rawDir, `osm-${name}.part.json`);

// Each query's answer is kept until the whole download is done, so a run
// that fails at the land query does not ask for the buildings again.
async function fetchOsm(area, resume) {
  const box = bboxString(area.bbox);
  const elements = [];
  const seen = new Set();
  for (const [name, build] of Object.entries(QUERIES)) {
    const query = `[out:json][timeout:180];(${build(box)});out geom;`;
    const part = partPath(area, name);
    let json = null;
    if (resume && fs.existsSync(part)) {
      try {
        json = JSON.parse(fs.readFileSync(part, 'utf8'));
        if (overpassProblem(json)) json = null;
        else console.log(`query ${name}: kept from the interrupted download`);
      } catch {
        json = null;
      }
    }
    if (!json) {
      console.log(`query ${name}`);
      json = await overpass(query);
      // Written whole or not at all: a run stopped mid-write leaves no
      // half file for the next run to choke on.
      writeJson(part, json);
    }
    let added = 0;
    for (const el of json.elements || []) {
      const key = `${el.type}:${el.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      elements.push(el);
      added += 1;
    }
    console.log(`  ${added} elements`);
  }
  return { elements, attribution: '© OpenStreetMap contributors' };
}

async function fetchTerrarium(area) {
  const range = tileRange(area.bbox, 14);
  const tiles = new Map();
  console.log(`elevation tiles z${range.z} x ${range.x0}-${range.x1} y ${range.y0}-${range.y1}`);
  for (let x = range.x0; x <= range.x1; x++) {
    for (let y = range.y0; y <= range.y1; y++) {
      const url = `${TERRARIUM}/${range.z}/${x}/${y}.png`;
      const png = await fetchRetry(url, { headers: { 'User-Agent': USER_AGENT } }, {
        read: async (res) => readTerrarium(Buffer.from(await res.arrayBuffer())),
      });
      tiles.set(`${x}_${y}`, png);
    }
  }
  const grid = makeGrid(area, (lon, lat) => sampleTerrarium(tiles, lon, lat, range.z));
  if (grid.valid < grid.total * 0.8) throw new Error('terrain tiles did not cover the area');
  return { grid, source: 'AWS Terrain Tiles / Mapzen Terrarium (includes SRTM and other open DEMs)' };
}

async function fetchOpenMeteo(area) {
  console.log('falling back to Open-Meteo elevation');
  const coarse = { ...area, terrainStep: Math.max(area.terrainStep, 30) };
  // Generate at most one batch of coordinates, without constructing
  // a dummy elevation grid or retaining the whole area's coordinate pairs.
  const { proj, originX, originZ, step, cols, rows } = gridLayout(coarse);
  const heights = new Float32Array(cols * rows);
  for (let i = 0; i < heights.length; i += 80) {
    const latitudes = [];
    const longitudes = [];
    const end = Math.min(i + 80, heights.length);
    for (let j = i; j < end; j++) {
      const [lon, lat] = proj.unproject(originX + (j % cols) * step, originZ + Math.floor(j / cols) * step);
      latitudes.push(lat);
      longitudes.push(lon);
    }
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${latitudes.join(',')}&longitude=${longitudes.join(',')}`;
    const values = await fetchRetry(url, { headers: { 'User-Agent': USER_AGENT } }, {
      read: async (res) => {
        const { elevation } = await res.json();
        if (!Array.isArray(elevation) || elevation.length !== end - i || !elevation.every(Number.isFinite)) {
          throw new Error(`Open-Meteo: incomplete elevation batch at sample ${i}`);
        }
        return elevation;
      },
    });
    heights.set(values, i);
    if (end < heights.length) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  let min = Infinity;
  let max = -Infinity;
  for (const h of heights) {
    if (h < min) min = h;
    if (h > max) max = h;
  }
  return {
    grid: { originX, originZ, step, cols, rows, heights, valid: heights.length, total: heights.length, min, max },
    source: 'Open-Meteo elevation (Copernicus DEM)',
  };
}

async function fetchDem(area) {
  try {
    return await fetchTerrarium(area);
  } catch (error) {
    console.warn(`terrarium failed: ${error.message}`);
    return fetchOpenMeteo(area);
  }
}

export async function fetchArea(area) {
  fs.mkdirSync(area.rawDir, { recursive: true });
  const osmPath = path.join(area.rawDir, 'osm.json');
  const demPath = path.join(area.rawDir, 'dem.bin');
  const metaPath = path.join(area.rawDir, 'dem.json');
  const cached = fs.existsSync(osmPath) && fs.existsSync(demPath) && fs.existsSync(metaPath);
  const record = rawRecord(area.rawDir);
  // Downloads from before area.json was written count as the area's own box;
  // one that did not finish counts as none.
  const fits = record ? !record.pending && sameBbox(record.bbox, area.bbox) : !area.custom;
  if (!area.force && cached && fits) {
    console.log(`using cached raw data in ${area.rawDir} (pass --force to download again)`);
    return;
  }
  // An interrupted download of this same box picks up where it stopped.
  const resume = !area.force && !!record?.pending && sameBbox(record.bbox, area.bbox);
  if (!resume) {
    for (const name of Object.keys(QUERIES)) fs.rmSync(partPath(area, name), { force: true });
    if (cached && !area.force) console.log('the cached raw data is for another box: downloading again');
  }
  // Until every file is written the raw data belongs to no box: a download
  // that fails half-way must not leave the old box's record over new data.
  writeJson(path.join(area.rawDir, 'area.json'), { pending: true, bbox: area.bbox });
  console.log(`fetch ${area.id}  ${area.bbox.south},${area.bbox.west} .. ${area.bbox.north},${area.bbox.east}`);
  const osm = await fetchOsm(area, resume);
  fs.writeFileSync(osmPath, JSON.stringify({ elements: osm.elements }));
  console.log(`wrote ${osm.elements.length} OSM elements`);
  const dem = await fetchDem(area);
  fs.writeFileSync(demPath, encodeTerrain(dem.grid));
  fs.writeFileSync(metaPath, JSON.stringify({
    source: dem.source,
    min: dem.grid.min,
    max: dem.grid.max,
    cols: dem.grid.cols,
    rows: dem.grid.rows,
    step: dem.grid.step,
    valid: dem.grid.valid,
  }, null, 2));
  console.log(`elevation ${dem.grid.min.toFixed(1)}..${dem.grid.max.toFixed(1)} m from ${dem.source}`);
  writeJson(path.join(area.rawDir, 'area.json'), { bbox: area.bbox });
  for (const name of Object.keys(QUERIES)) fs.rmSync(partPath(area, name), { force: true });
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/'));
if (isMain || process.argv[1]?.endsWith('fetch.mjs')) fetchArea(resolveArea()).catch((error) => {
  console.error(error);
  process.exit(1);
});
