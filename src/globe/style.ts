// The globe: satellite imagery as it is, light relief shading from far away, a thin atmosphere and
// the live night side. Elevation colours are optional. Traffic layers are added on top.
import type { RasterLayerSpecification, SkySpecification, StyleSpecification } from 'maplibre-gl'
import { NIGHT_CORNERS } from './night'

const IMAGERY_URL: string =
  import.meta.env.VITE_IMAGERY_URL ??
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
// Elevation in metres, including the sea floor (AWS Terrain Tiles, Terrarium encoding)
const ELEVATION_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

export const GLOBE_DEFAULTS = {
  center: [78, 20] as [number, number],
  zoom: 2.1,
  minZoom: 0.8,
  maxZoom: 16,
}

export const TERRAIN_SOURCE = 'terrain'
export const RELIEF_LAYER = 'globe-relief-colour'
export const NIGHT_LAYER = 'globe-night'
export const NIGHT_SOURCE = 'globe-night'

const SKY: SkySpecification = {
  'sky-color': '#0b1d3a',
  'sky-horizon-blend': 0.6,
  'horizon-color': '#8fc4f2',
  'horizon-fog-blend': 0.6,
  'fog-color': '#a9c6de',
  'fog-ground-blend': 0.85, // haze only near the horizon
  'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.9, 5, 0.75, 8, 0.2, 10, 0],
}

const elevationSource = {
  type: 'raster-dem' as const,
  tiles: [ELEVATION_URL],
  encoding: 'terrarium' as const,
  tileSize: 256,
  maxzoom: 14,
}

export function globeStyle(night: string): StyleSpecification {
  const nightLayer: RasterLayerSpecification = {
    id: NIGHT_LAYER,
    type: 'raster',
    source: NIGHT_SOURCE,
    // lighter close up, so streets and runways stay readable at night
    paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 1, 12, 0.5], 'raster-fade-duration': 0 },
  }
  return {
    version: 8,
    projection: { type: 'globe' },
    sky: SKY,
    sources: {
      imagery: {
        type: 'raster',
        tiles: [IMAGERY_URL],
        tileSize: 256,
        maxzoom: 17,
        attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      },
      // MapLibre renders better when 3D terrain and shading each have their own source; the browser caches the tiles
      [TERRAIN_SOURCE]: { ...elevationSource, attribution: 'Terrain data © Mapzen, AWS Open Data' },
      relief: elevationSource,
      [NIGHT_SOURCE]: { type: 'image', url: night, coordinates: NIGHT_CORNERS },
    },
    layers: [
      { id: 'space', type: 'background', paint: { 'background-color': '#0a1a2f' } },
      {
        id: 'imagery',
        type: 'raster',
        source: 'imagery',
        paint: { 'raster-fade-duration': 180 }, // no colour grading: the photographs look most real untouched
      },
      {
        id: RELIEF_LAYER,
        type: 'color-relief',
        source: 'relief',
        maxzoom: 10,
        layout: { visibility: 'none' },
        paint: {
          'color-relief-color': [
            'interpolate', ['linear'], ['elevation'],
            -8000, '#04122a',
            -4000, '#0a2a52',
            -1500, '#11456f',
            -150, '#2a7d96',
            -1, '#4f9da6',
            1, '#4d7043',
            400, '#6f8a4c',
            1200, '#a0945c',
            2500, '#93714f',
            4000, '#8d7a6e',
            5200, '#dfe3e6',
            6500, '#ffffff',
          ],
          // strongest from space, gone by the time the photographs show real detail
          'color-relief-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.55, 5, 0.4, 8, 0.14, 10, 0],
        },
      },
      {
        id: 'globe-hillshade',
        type: 'hillshade',
        source: 'relief',
        maxzoom: 9, // the photographs carry their own shadows close up, and shading costs frames
        paint: {
          'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 1, 0.3, 5, 0.22, 9, 0],
          'hillshade-shadow-color': '#071020',
          'hillshade-highlight-color': '#fff3dc',
          'hillshade-accent-color': '#1c3048',
          'hillshade-illumination-direction': 315,
          'hillshade-illumination-anchor': 'map',
        },
      },
      nightLayer,
    ],
  }
}
