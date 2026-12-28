import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const require = createRequire(import.meta.url);

function copyPdfWorkerPlugin(): Plugin {
  let outDir = 'dist';
  let workerPath = '';
  try {
    workerPath = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs');
  } catch {
    workerPath = '';
  }
  return {
    name: 'afterglow-pdf-worker',
    configResolved(cfg) {
      outDir = path.resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/pdf.worker.min.mjs', (_req, res, next) => {
        if (!workerPath || !fs.existsSync(workerPath)) return next();
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        fs.createReadStream(workerPath).pipe(res);
      });
    },
    closeBundle() {
      if (!workerPath || !fs.existsSync(workerPath)) return;
      fs.mkdirSync(outDir, { recursive: true });
      fs.copyFileSync(workerPath, path.join(outDir, 'pdf.worker.min.mjs'));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), copyPdfWorkerPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
    watch: {
      // 编辑器/工具的原子写临时目录（.*.tmpdir）会在 Windows 上瞬时锁定并打断文件监听
      ignored: ['**/*.tmpdir/**', '**/.*.tmpdir/**'],
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'zustand', 'framer-motion'],
          charts: ['recharts'],
          pdf: ['pdfjs-dist'],
          three: ['three'],
        },
      },
    },
  },
});
