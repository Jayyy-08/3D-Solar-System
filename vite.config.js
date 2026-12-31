import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Strips the local vendor importmap only when running inside Vite so Vite
 * bundles `node_modules/three`, while plain HTTP servers / Live Server /
 * LAUNCH.bat use `./vendor/three/` natively with zero Node.js required.
 */
function stripVendorImportMap() {
  return {
    name: 'strip-vendor-importmap',
    transformIndexHtml(html) {
      return html.replace(
        /\s*<!--\s*LOCAL_IMPORTMAP_START\s*-->[\s\S]*?<!--\s*LOCAL_IMPORTMAP_END\s*-->/,
        '',
      );
    },
  };
}

/**
 * Copies `./assets` (real 2K planet textures) into `./dist/assets` on build so
 * both plain static servers and Vite production builds resolve `./assets/textures/...`.
 */
function copyAssetsDir() {
  return {
    name: 'copy-assets-dir',
    closeBundle() {
      const src = path.resolve('assets');
      const dest = path.resolve('dist/assets');
      if (fs.existsSync(src)) {
        fs.cpSync(src, dest, { recursive: true });
      }
      const musicSrc = path.resolve('music.mp3');
      if (fs.existsSync(musicSrc)) {
        fs.copyFileSync(musicSrc, path.resolve('dist/music.mp3'));
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [stripVendorImportMap(), copyAssetsDir()],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 650,
  },
  server: {
    port: 5173,
    open: false,
  },
});
