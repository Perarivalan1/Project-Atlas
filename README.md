# ATLAS

Minimal, interactive 3D globe. Stack: Vite, React, TypeScript, Tailwind CSS v4, MapLibre GL JS (globe projection), Lucide.

## Run
```
npm install
npm run dev
```
Open the printed URL (usually http://localhost:5173). Needs an internet connection for imagery tiles.

## Configuration
- `src/config/mapConfig.ts` holds the globe style and default view.
- Imagery defaults to Esri World Imagery (no key, attribution required). Override with `VITE_IMAGERY_URL` in a `.env` file (any XYZ raster tile URL).

## Controls
Drag to rotate, scroll or pinch to zoom, right-drag or Ctrl-drag to rotate bearing. Side buttons: zoom, reset north, reset view, auto-rotate.
