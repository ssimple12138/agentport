import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const webRoot = path.dirname(fileURLToPath(import.meta.url));
const apiTarget = process.env.VITE_API_TARGET ?? 'http://127.0.0.1:4318';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@agentport/core/api': path.resolve(webRoot, '../core/src/api-types.ts'),
      '@agentport/core': path.resolve(webRoot, '../core/src/index.ts'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
      '/auth': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@xyflow/react') || id.includes('@xyflow/system')) {
            return 'vendor-flow';
          }
          if (id.includes('recharts') || id.includes('d3-')) {
            return 'vendor-charts';
          }
          if (id.includes('@tanstack/react-table') || id.includes('@tanstack/table-core')) {
            return 'vendor-table';
          }
          if (
            (id.includes('shiki') || id.includes('@shikijs')) &&
            !id.includes('/langs/') &&
            !id.includes('\\langs\\') &&
            !id.includes('@shikijs/langs')
          ) {
            return 'vendor-shiki';
          }
          if (id.includes('lucide-react') || id.includes('cmdk') || id.includes('diff')) {
            return 'vendor-ui';
          }
          return undefined;
        },
      },
    },
  },
});
