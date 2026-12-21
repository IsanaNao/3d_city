// Tile worker: fetch, decode and mesh city tiles off the main thread. The
// main thread sends the city context once, then asks for tiles by key and
// may cancel a request the camera has moved away from.
import { buildTile, tileContext, tileTransferables } from '../shared/tilebuild.js';

let ctx = null;
const pending = new Map();

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    ctx = tileContext(msg);
    return;
  }
  if (msg.type === 'cancel') {
    pending.get(msg.key)?.abort();
    return;
  }
  if (msg.type !== 'tile') return;
  const abort = new AbortController();
  pending.set(msg.key, abort);
  try {
    const res = await fetch(msg.url, { signal: abort.signal });
    if (!res.ok) throw new Error(`tile ${msg.key} ${res.status}`);
    const buffer = await res.arrayBuffer();
    if (abort.signal.aborted) throw new DOMException('cancelled', 'AbortError');
    const result = buildTile(buffer, ctx);
    self.postMessage({ type: 'tile', key: msg.key, result }, tileTransferables(result));
  } catch (error) {
    const cancelled = error?.name === 'AbortError';
    self.postMessage({ type: 'failed', key: msg.key, cancelled, message: cancelled ? '' : String(error) });
  } finally {
    pending.delete(msg.key);
  }
};
