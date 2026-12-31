import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import { createCamsHandler } from './server/camsApi.ts'
import { flightsPlugin } from './server/flightsApi.ts'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // '' prefix: also reads variables without VITE_, which stay on the server (never sent to the browser).
  const env = loadEnv(mode, process.cwd(), '')
  return {
    // Serves /api/flights (adsb.lol positions with shared cache and rate-limit handling).
    plugins: [
      react(),
      tailwindcss(),
      flightsPlugin(env, process.cwd()),
      { name: 'atlas-cams', configureServer: (server) => void server.middlewares.use('/api/cams', createCamsHandler(env)) },
    ],
    // MapLibre locates its web worker relative to its own file. Pre-bundling
    // moves that file and breaks the path ("Worker failed to load").
    optimizeDeps: { exclude: ['maplibre-gl'] },
    build: {
      // libraries in their own files stay cached in the browser when only the app code changes
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
              { name: 'three', test: /node_modules[\\/]three/ },
              { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            ],
          },
        },
      },
      chunkSizeWarningLimit: 1100, // MapLibre on its own is about 1 MB
    },
  }
})
