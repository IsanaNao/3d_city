import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseArgs, parseBbox, rawRecord, resolveArea } from '../pipeline/config.mjs';
import { fetchArea } from '../pipeline/fetch.mjs';
import { compileArea } from '../pipeline/compile.mjs';
import { decodeTerrain } from '../../src/shared/terrain.js';
import { makeProjection } from '../../src/shared/geo.js';

test('compiling without --bbox takes the box the raw data was downloaded for', () => {
  const id = `zz-test-${process.pid}`;
  assert.throws(() => resolveArea([`--area=${id}`], { preferRaw: true }), /unknown area/);
  const rawDir = resolveArea([`--area=${id}`, '--bbox=31.10,121.40,31.12,121.43']).rawDir;
  fs.mkdirSync(rawDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(rawDir, 'area.json'), JSON.stringify({ bbox: { south: 31.10, west: 121.40, north: 31.12, east: 121.43 } }));
    // What the recompile notice tells the user to run.
    const area = resolveArea([`--area=${id}`], { preferRaw: true });
    assert.deepEqual(area.bbox, { south: 31.10, west: 121.40, north: 31.12, east: 121.43 });
    assert.ok(Math.abs(area.origin[0] - 121.415) < 1e-9);
    // The download alone still needs to be told the box.
    assert.throws(() => resolveArea([`--area=${id}`]), /unknown area/);
  } finally {
    fs.rmSync(rawDir, { recursive: true, force: true });
  }
});

test('a --bbox of its own is its own area, centred on itself, and a reversed box is refused', () => {
  assert.equal(parseArgs([]).area, 'bund');
  assert.equal(parseArgs(['--bbox=31.22,121.47,31.25,121.51']).area, 'custom');
  assert.equal(parseArgs(['--area=bund', '--bbox=31.22,121.47,31.25,121.51']).area, 'bund');
  const custom = resolveArea(['--bbox=31.10,121.40,31.12,121.43']);
  assert.equal(custom.id, 'custom');
  assert.ok(Math.abs(custom.origin[0] - 121.415) < 1e-9 && Math.abs(custom.origin[1] - 31.11) < 1e-9);
  assert.ok(custom.rawDir.endsWith(path.join('raw', 'custom')));
  // Growing the Bund keeps its origin.
  const grown = resolveArea(['--area=bund', '--bbox=31.19,121.46,31.27,121.56']);
  assert.deepEqual(grown.origin, resolveArea([]).origin);
  assert.throws(() => parseBbox('31.25,121.47,31.22,121.51'), /south/);
  assert.throws(() => parseBbox('31.22,121.51,31.25,121.47'), /west/);
  assert.throws(() => parseBbox('31.22,121.47,31.25'), /four numbers/);
  assert.throws(() => parseBbox('30,120,32,122'), /half a degree/);
  assert.throws(() => parseArgs(['--area=../x']), /area/);
});

// A fake network: Overpass answers with a few streets and blocks around the
// box, the Terrarium tiles are missing, and Open-Meteo gives a flat 5 m.
function fakeNetwork(calls) {
  return async (url, options = {}) => {
    const href = String(url);
    calls.push(href.split('?')[0]);
    // A missing tile is not retried, so the fallback is reached at once.
    if (href.includes('elevation-tiles-prod')) return new Response('', { status: 404 });
    if (href.includes('open-meteo')) {
      const n = new URL(href).searchParams.get('latitude').split(',').length;
      return Response.json({ elevation: Array(n).fill(5) });
    }
    if (href.includes('interpreter')) {
      const query = decodeURIComponent(String(options.body).slice(5));
      const m = query.match(/\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/);
      const [s, w, n, e] = m.slice(1).map(Number);
      const proj = makeProjection((w + e) / 2, (s + n) / 2);
      const ll = (x, z) => { const [lon, lat] = proj.unproject(x, z); return { lon, lat }; };
      const elements = [];
      let id = 1;
      if (query.includes('"building"')) {
        for (let x = -120; x < 120; x += 60) {
          for (let z = -120; z < 120; z += 60) {
            elements.push({ type: 'way', id: id++, tags: { building: 'yes', height: '24' }, geometry: [[x, z], [x + 30, z], [x + 30, z + 30], [x, z + 30], [x, z]].map(([a, b]) => ll(a, b)) });
          }
        }
      }
      if (query.includes('"highway"')) {
        elements.push({ type: 'way', id: 1000, tags: { highway: 'secondary' }, geometry: [ll(-150, -15), ll(150, -15)] });
        elements.push({ type: 'way', id: 1001, tags: { highway: 'secondary' }, geometry: [ll(-15, -150), ll(-15, 150)] });
      }
      return Response.json({ version: 0.6, elements });
    }
    throw new Error(`unexpected request ${href}`);
  };
}

test('the pipeline downloads and compiles the box it was given, and reuses the download only for that box', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-'));
  const realFetch = globalThis.fetch;
  const { log, warn } = console;
  const calls = [];
  globalThis.fetch = fakeNetwork(calls);
  console.log = () => {};
  console.warn = () => {};
  try {
    const at = (argv) => ({
      ...resolveArea(argv),
      rawDir: path.join(dir, 'raw'),
      outDir: path.join(dir, 'tiles', 'custom'),
      tilesRoot: path.join(dir, 'tiles'),
    });
    const first = at(['--bbox=31.100,121.400,31.103,121.4035']);
    await fetchArea(first);
    const downloads = calls.length;
    assert.ok(calls.some((c) => c.includes('interpreter')));
    await compileArea(first);
    const manifest = JSON.parse(fs.readFileSync(path.join(first.outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.id, 'custom');
    assert.ok(manifest.counts.buildings >= 10);
    assert.deepEqual(manifest.bbox, first.bbox);

    // The same box again: nothing is downloaded.
    await fetchArea(first);
    assert.equal(calls.length, downloads);

    // Another box: downloaded again, and compiling the old download for it is refused.
    const moved = at(['--bbox=31.110,121.410,31.113,121.4135']);
    await assert.rejects(compileArea({ ...moved, rawDir: path.join(dir, 'raw') }), /another box/);
    await fetchArea(moved);
    assert.ok(calls.length > downloads);
    await compileArea(moved);

    // A download that fails half-way (no elevation from either source) leaves
    // the raw data marked unfinished: neither reused nor compiled.
    const third = at(['--bbox=31.120,121.420,31.123,121.4235']);
    const network = globalThis.fetch;
    globalThis.fetch = async (url, options) => (/elevation|open-meteo/.test(String(url)) ? new Response('', { status: 400 }) : network(url, options));
    await assert.rejects(fetchArea(third));
    globalThis.fetch = network;
    assert.equal(rawRecord(third.rawDir).pending, true);
    await assert.rejects(compileArea(moved), /did not finish/);
    await assert.rejects(compileArea(third), /did not finish/);
    // A run stopped while writing one answer leaves it cut short: it is asked for again.
    const cut = path.join(third.rawDir, 'osm-land.part.json');
    fs.writeFileSync(cut, fs.readFileSync(cut, 'utf8').slice(0, 20));
    // A parseable but incomplete answer must also be downloaded again.
    fs.writeFileSync(path.join(third.rawDir, 'osm-roads.part.json'),
      JSON.stringify({ elements: [], remark: 'runtime error: timed out' }));
    const before = calls.length;
    await fetchArea(third);
    assert.equal(calls.slice(before).filter((c) => c.includes('interpreter')).length, 2, 'only damaged answers are asked for again');
    assert.ok(calls.length > before, 'an unfinished download is fetched again');
    assert.equal(rawRecord(third.rawDir).pending, undefined);
    assert.deepEqual(fs.readdirSync(third.rawDir).filter((f) => f.includes('.part.')), []);
    await compileArea(third);
  } finally {
    globalThis.fetch = realFetch;
    console.log = log;
    console.warn = warn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a short Open-Meteo batch is retried in place and preserves sample order', async (t) => {
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevation-'));
  t.after(() => fs.rmSync(rawDir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const area = { ...resolveArea(['--bbox=31.10,121.40,31.103,121.4035']), rawDir };
  const network = fakeNetwork([]);
  const batches = [];
  let sample = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).includes('open-meteo')) return network(url, options);
    batches.push(url);
    const count = new URL(url).searchParams.get('latitude').split(',').length;
    if (batches.length === 2) return Response.json({ elevation: [7] });
    return Response.json({ elevation: Array.from({ length: count }, () => sample++) });
  });
  await fetchArea(area);
  assert.ok(batches.length >= 3);
  assert.equal(batches[1], batches[2]);
  assert.notEqual(batches[0], batches[1]);
  const grid = decodeTerrain(fs.readFileSync(path.join(rawDir, 'dem.bin')));
  assert.equal(grid.heights.length, sample);
  assert.ok(grid.heights.every((h, i) => h === i));
});
