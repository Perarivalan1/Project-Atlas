import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import { flightsPlugin } from './server/flightsApi.ts'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // '' prefix: also reads variables without VITE_, which stay on the server (never sent to the browser).
  const env = loadEnv(mode, process.cwd(), '')
  return {
    // Serves /api/flights (OpenSky worldwide snapshot with shared cache and rate-limit handling).
    plugins: [react(), tailwindcss(), flightsPlugin(env, process.cwd())],
    // MapLibre locates its web worker relative to its own file. Pre-bundling
    // moves that file and breaks the path ("Worker failed to load").
    optimizeDeps: { exclude: ['maplibre-gl'] },
  }
})
