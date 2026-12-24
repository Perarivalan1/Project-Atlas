import type { SkySpecification, StyleSpecification } from 'maplibre-gl'

/**
 * Replaceable globe style.
 *
 * Default: Esri World Imagery satellite tiles (public, no API key; the
 * attribution below is required). To use another imagery source, set
 * VITE_IMAGERY_URL to any XYZ raster tile template ({z}/{x}/{y}), or
 * replace GLOBE_STYLE entirely.
 */
const IMAGERY_URL: string =
  import.meta.env.VITE_IMAGERY_URL ??
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'

const IMAGERY_ATTRIBUTION =
  'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community'

export const LAYER_IDS = {
  imagery: 'imagery',
} as const

const GLOBE_SKY: SkySpecification = {
  'sky-color': '#0b1a33',
  'horizon-color': '#4aa8d8',
  'fog-color': '#0d2038',
  'sky-horizon-blend': 0.5,
  'horizon-fog-blend': 0.6,
  'fog-ground-blend': 0.2,
  'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
}

export const GLOBE_STYLE: StyleSpecification = {
  version: 8,
  projection: { type: 'globe' },
  sources: {
    imagery: {
      type: 'raster',
      tiles: [IMAGERY_URL],
      tileSize: 256,
      maxzoom: 17,
      attribution: IMAGERY_ATTRIBUTION,
    },
  },
  // No opaque background layer: MapLibre clears to transparent alpha so the
  // Starfield canvas rendered behind the map is visible around the sphere.
  layers: [
    {
      id: LAYER_IDS.imagery,
      type: 'raster',
      source: 'imagery',
      paint: { 'raster-fade-duration': 150, 'raster-saturation': -0.05 },
    },
  ],
  sky: GLOBE_SKY,
}

export const GLOBE_DEFAULTS = {
  /** [longitude, latitude] — GeoJSON order everywhere in the app */
  center: [78, 20] as [number, number],
  zoom: 2.1,
  minZoom: 0.8,
  maxZoom: 16,
}
