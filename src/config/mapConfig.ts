
import type { SkySpecification, StyleSpecification } from 'maplibre-gl'

const IMAGERY_URL: string =
  import.meta.env.VITE_IMAGERY_URL ??
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'

const IMAGERY_ATTRIBUTION =
  'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community'

const TERRAIN_ATTRIBUTION =
  'Terrain data © Mapzen, AWS Open Data'

export const LAYER_IDS = {
  imagery: 'imagery',
} as const

// Rich orbital Rayleigh-scattering atmosphere & horizon haze.
const GLOBE_SKY: SkySpecification = {
  'sky-color': '#091a38',
  'sky-horizon-blend': 0.5,
  'horizon-color': '#4da6ff',
  'horizon-fog-blend': 0.72,
  'fog-color': '#071226',
  'fog-ground-blend': 0.42,
  'atmosphere-blend': [
    'interpolate',
    ['linear'],
    ['zoom'],
    0, 1,
    5, 1,
    8, 0.3,
    10, 0,
  ],
}

export const GLOBE_STYLE: StyleSpecification = {
  version: 8,

  projection: {
    type: 'globe',
  },

  sky: GLOBE_SKY,

  sources: {
    // Satellite imagery
    imagery: {
      type: 'raster',
      tiles: [IMAGERY_URL],
      tileSize: 256,
      maxzoom: 17,
      attribution: IMAGERY_ATTRIBUTION,
    },

    // Global elevation data (AWS Terrain Tiles / Terrarium encoding)
    terrain: {
      type: 'raster-dem',
      tiles: [
        'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
      ],
      encoding: 'terrarium',
      tileSize: 256,
      minzoom: 0,
      maxzoom: 15,
      attribution: TERRAIN_ATTRIBUTION,
    },
  },

  layers: [
    {
      id: LAYER_IDS.imagery,
      type: 'raster',
      source: 'imagery',
      paint: {
        'raster-fade-duration': 180,
        'raster-saturation': 0.08,
        'raster-contrast': 0.08,
        'raster-brightness-min': 0.02,
      },
    },
    {
      id: 'terrain-hillshade',
      type: 'hillshade',
      source: 'terrain',
      paint: {
        'hillshade-exaggeration': 0.32,
        'hillshade-shadow-color': 'rgba(2, 6, 16, 0.68)',
        'hillshade-highlight-color': 'rgba(255, 248, 232, 0.24)',
        'hillshade-accent-color': 'rgba(56, 110, 180, 0.14)',
        'hillshade-illumination-direction': 315,
      },
    },
  ],
}

export const GLOBE_DEFAULTS = {
  center: [78, 20] as [number, number],
  zoom: 2.1,
  minZoom: 0.8,
  maxZoom: 16,
}
