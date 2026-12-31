# ATLAS

Minimal, interactive 3D globe. Stack: Vite, React, TypeScript, Tailwind CSS v4, MapLibre GL JS (globe projection), Lucide.

## Run
```
npm install
npm run dev
```
Open the printed URL (usually http://localhost:5173). Needs an internet connection for imagery tiles.

## Configuration
- `src/globe/` holds the globe: `style.ts` (imagery, terrain colours, relief, atmosphere, default view), `night.ts` and `sun.ts` (live day and night), `useGlobe.ts` (the map itself).
- Imagery defaults to Esri World Imagery (no key, attribution required). Override with `VITE_IMAGERY_URL` in a `.env` file (any XYZ raster tile URL).

## Live cameras
Select a station or airport and press **Live cameras**. It shows public webcams within 10 km from [Windy](https://api.windy.com/webcams) plus a YouTube live search. Station and airport CCTV is not public, so it is not shown.
Get a free key at https://api.windy.com/keys and set `WINDY_WEBCAMS_KEY` on Render (or in `.env` for `npm run dev`).

## Controls
Drag to rotate, scroll or pinch to zoom, right-drag or Ctrl-drag to rotate bearing. Side buttons: zoom, reset north, reset view, auto-rotate.
