import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'public');

// IDM treats any URL ending in .bin as a download and steals the browser fetch.
// Disk files stay *.bin; the dev server answers the same bytes at *.tile.
function cityTileMiddleware(req, res, next) {
  const pathname = decodeURIComponent((req.url || '').split('?')[0]);
  if (!pathname.startsWith('/tiles/') || !pathname.endsWith('.tile')) return next();
  const file = path.resolve(publicDir, pathname.slice(1).replace(/\.tile$/, '.bin'));
  if (file !== publicDir && !file.startsWith(publicDir + path.sep)) return next();
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) return next();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/vnd.shanghai.tile');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'no-cache');
    fs.createReadStream(file).pipe(res);
  });
}

// A static build has no middleware, so dist/ carries the *.tile names itself.
function renameTiles(dir) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) n += renameTiles(file);
    else if (entry.name.endsWith('.bin')) {
      fs.renameSync(file, file.replace(/\.bin$/, '.tile'));
      n += 1;
    }
  }
  return n;
}

export default defineConfig({
  // Relative base so the same build works at a domain root or under GitHub Pages.
  base: './',
  plugins: [{
    name: 'city-tiles',
    configureServer(server) {
      server.middlewares.use(cityTileMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(cityTileMiddleware);
    },
    writeBundle(options) {
      renameTiles(path.join(options.dir || 'dist', 'tiles'));
    },
  }],
  server: { host: '127.0.0.1', port: 4317, strictPort: true },
  preview: { host: '127.0.0.1', port: 4317, strictPort: true },
  build: {
    target: 'es2022',
    // three.js alone is ~650 kB minified and cannot be split further.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // three.js and the post-processing stack change far less often than
        // the city code; separate chunks stay cached across deploys.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/three/')) return 'three';
          if (id.includes('/postprocessing/') || id.includes('/n8ao/')) return 'post';
          return 'vendor';
        },
      },
    },
  },
  // three-mesh-bvh starts its BVH worker from a URL next to its own module;
  // pre-bundling would move the module and break that URL in development.
  optimizeDeps: { exclude: ['three-mesh-bvh'] },
  // The traffic worker imports shared modules; module workers keep them as imports.
  worker: { format: 'es' },
});
