// Download, then compile, the same area. `npm run pipeline -- --bbox=...`
// used to run fetch.mjs && compile.mjs, and npm hands the extra arguments
// to the last command only: the download ignored --bbox.
import { resolveArea } from './config.mjs';
import { fetchArea } from './fetch.mjs';
import { compileArea } from './compile.mjs';

try {
  const area = resolveArea();
  await fetchArea(area);
  await compileArea(area);
} catch (error) {
  console.error(error);
  process.exit(1);
}
