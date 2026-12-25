
import type { Feature, FeatureCollection, Point } from 'geojson'
import {
  Marker,
  type GeoJSONSource,
  type Map as MapLibreMap,
} from 'maplibre-gl'

import { RAD, bearingDeg, distanceNm } from './flightGeo'

type AirportRow = [
  icao: string,
  iata: string,
  name: string,
  lat: number,
  lon: number,
  rank: number,
]

export interface Airport {
  icao: string
  iata: string
  name: string
  lat: number
  lon: number
  rank: number
}

interface AirportFile {
  airports: AirportRow[]
  runways: Record<string, Array<[number, number, number, number]>>
}

const SOURCE = 'atlas-airports'
const ICON = 'atlas-airport'

const ICON_URLS = [
  '/airport-icon.png',
  '/airport-icon.svg',
]

const LAYERS = [
  { id: 'atlas-airports-0', rank: 0, minzoom: 2.6 },
  { id: 'atlas-airports-1', rank: 1, minzoom: 5 },
  { id: 'atlas-airports-2', rank: 2, minzoom: 7 },
]

// Airport names appear progressively as the map zooms in.
const LABEL_MIN_ZOOM = [7, 8, 9.5]

const MAX_LABELS = 70

// No maplibregl type reference needed.
const ICON_SIZE = [
  'interpolate',
  ['linear'],
  ['zoom'],
    2, 0.06,
  5, 0.09,
  8, 0.13,
  11, 0.17,
  14, 0.22,
] as const

let filePromise: Promise<AirportFile | null> | undefined
let iconPromise: Promise<ImageData | null> | undefined

// --------------------------------------------------
// LOAD AIRPORT DATA
// --------------------------------------------------

function loadFile(): Promise<AirportFile | null> {
  filePromise ??= fetch('/airports.json')
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`Airport data request failed: ${response.status}`)
      }

      const data = await response.json() as AirportFile

      if (!Array.isArray(data.airports)) {
        throw new Error('Invalid airports.json: airports array missing')
      }

      return {
        airports: data.airports,
        runways: data.runways ?? {},
      }
    })
    .catch((error) => {
      console.error('[ATLAS] Airport data failed to load:', error)
      return null
    })

  return filePromise
}

// --------------------------------------------------
// CUSTOM AIRPORT ICON
// --------------------------------------------------

async function loadOwnIcon(): Promise<ImageData | null> {
  for (const url of ICON_URLS) {
    let objectUrl: string | undefined

    try {
      const response = await fetch(url, {
        cache: 'no-cache',
      })

      if (!response.ok) continue

      const blob = await response.blob()

      const image = new Image()

      objectUrl = URL.createObjectURL(blob)
      image.src = objectUrl

      await image.decode()

      const size = 100

      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size

      const ctx = canvas.getContext('2d')

      if (!ctx) continue

      const imageWidth = image.naturalWidth || size
      const imageHeight = image.naturalHeight || size

      const scale = Math.min(
        size / imageWidth,
        size / imageHeight,
      )

      const width = imageWidth * scale
      const height = imageHeight * scale

      ctx.clearRect(0, 0, size, size)

      ctx.drawImage(
        image,
        (size - width) / 2,
        (size - height) / 2,
        width,
        height,
      )

      console.info(`[ATLAS] Loaded airport icon: ${url}`)

      return ctx.getImageData(0, 0, size, size)
    } catch (error) {
      console.warn(`[ATLAS] Could not load ${url}:`, error)
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }

  return null
}

function getOwnIcon(): Promise<ImageData | null> {
  iconPromise ??= loadOwnIcon()
  return iconPromise
}

// --------------------------------------------------
// BUILT-IN FALLBACK ICON
// --------------------------------------------------

function airportIcon(): ImageData {
  const size = 48

  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size

  const ctx = canvas.getContext('2d')

  if (!ctx) {
    throw new Error('Could not create airport icon canvas')
  }

  ctx.strokeStyle = '#ffffff'
  ctx.lineCap = 'round'
  ctx.lineWidth = 4

  ctx.beginPath()
  ctx.arc(24, 24, 17, 0, Math.PI * 2)
  ctx.stroke()

  ctx.lineWidth = 4.5

  ctx.beginPath()
  ctx.moveTo(15, 33)
  ctx.lineTo(33, 15)

  ctx.moveTo(15, 15)
  ctx.lineTo(33, 33)

  ctx.stroke()

  return ctx.getImageData(0, 0, size, size)
}

// --------------------------------------------------
// PUBLIC API
// --------------------------------------------------

export interface AirportLayer {
  nearest(
    lat: number,
    lon: number,
    maxNm: number,
  ): Airport | undefined

  takeoffOnRunway<T extends number[]>(
    points: T[],
  ): T[] | undefined

  destroy(): void
}

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function longitudeDifference(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180)
}

function validCoordinates(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  )
}

// --------------------------------------------------
// MOUNT AIRPORT LAYER
// --------------------------------------------------

export function mountAirports(map: MapLibreMap): AirportLayer {
  let airports: Airport[] = []
  let runways: AirportFile['runways'] = {}

  let stopped = false
  let timer: number | undefined
  let styleGeneration = 0

  const labels = new Map<string, Marker>()

  // ------------------------------------------------
  // AIRPORT LABELS
  // ------------------------------------------------

  function refreshLabels() {
    if (stopped) return

    const zoom = map.getZoom()

    const wanted = new Map<string, Airport>()

    if (zoom >= LABEL_MIN_ZOOM[0]) {
      const center = map.getCenter()
      const container = map.getContainer()

      const halfDiagonal = Math.hypot(
        container.clientWidth,
        container.clientHeight,
      ) / 2

      const radiusDeg = Math.min(
        100,
        (halfDiagonal * 360) /
          (512 * 2 ** zoom) * 1.05,
      )

      const minDot = Math.cos(radiusDeg * RAD)

      const cosLat = Math.cos(center.lat * RAD)

      const cx = cosLat * Math.cos(center.lng * RAD)
      const cy = cosLat * Math.sin(center.lng * RAD)
      const cz = Math.sin(center.lat * RAD)

      for (const airport of airports) {
        const labelZoom = LABEL_MIN_ZOOM[airport.rank]

        if (zoom < labelZoom) continue

        const airportCosLat = Math.cos(airport.lat * RAD)

        const dot =
          airportCosLat * Math.cos(airport.lon * RAD) * cx +
          airportCosLat * Math.sin(airport.lon * RAD) * cy +
          Math.sin(airport.lat * RAD) * cz

        if (dot < minDot) continue

        wanted.set(airport.icao, airport)

        if (wanted.size >= MAX_LABELS) break
      }
    }

    // Remove labels no longer needed.
    for (const [id, marker] of labels) {
      if (!wanted.has(id)) {
        marker.remove()
        labels.delete(id)
      }
    }

    // Create newly visible labels.
    for (const [id, airport] of wanted) {
      if (labels.has(id)) continue

      const element = document.createElement('div')

      element.textContent = airport.name

      element.style.cssText = `
        pointer-events: none;
        white-space: nowrap;
        font: 500 10px Inter, system-ui, sans-serif;
        color: #cfe0ec;
        text-shadow:
          0 0 3px #04101c,
          0 0 3px #04101c,
          0 0 6px #04101c;
      `

      const marker = new Marker({
        element,
        anchor: 'left',
        offset: [10, 0],
      })
        .setLngLat([
          airport.lon,
          airport.lat,
        ])
        .addTo(map)

      labels.set(id, marker)
    }
  }

  // ------------------------------------------------
  // GEOJSON SOURCE
  // ------------------------------------------------

  function createSource() {
    if (map.getSource(SOURCE)) return

    const data: FeatureCollection<Point> = {
      type: 'FeatureCollection',
      features: airports.map((airport): Feature<Point> => ({
        type: 'Feature',
        properties: {
          rank: airport.rank,
          icao: airport.icao,
        },
        geometry: {
          type: 'Point',
          coordinates: [
            airport.lon,
            airport.lat,
          ],
        },
      })),
    }

    map.addSource(SOURCE, {
      type: 'geojson',
      data,
    })
  }

  function updateSource() {
    map.getSource<GeoJSONSource>(SOURCE)?.setData({
      type: 'FeatureCollection',
      features: airports.map((airport): Feature<Point> => ({
        type: 'Feature',
        properties: {
          rank: airport.rank,
          icao: airport.icao,
        },
        geometry: {
          type: 'Point',
          coordinates: [
            airport.lon,
            airport.lat,
          ],
        },
      })),
    })
  }

  // ------------------------------------------------
  // AIRPORT ICON LAYERS
  // ------------------------------------------------

  function addAirportLayers() {
    for (const layer of LAYERS) {
      if (map.getLayer(layer.id)) continue

      map.addLayer({
        id: layer.id,
        type: 'symbol',
        source: SOURCE,

        minzoom: layer.minzoom,

        filter: [
          '==',
          ['get', 'rank'],
          layer.rank,
        ],

        layout: {
          'icon-image': ICON,

          'icon-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            2, 0.45,
            5, 0.65,
            8, 0.85,
            11, 1.0,
            14, 1.2,
          ],

          'icon-allow-overlap': true,
          'icon-ignore-placement': true,

          'icon-rotation-alignment': 'viewport',
          'icon-pitch-alignment': 'viewport',
        },

        paint: {
          'icon-opacity': 0.9,
        },
      })
    }
  }

  // ------------------------------------------------
  // INITIALIZE MAP STYLE
  // ------------------------------------------------

  async function initializeStyle() {
    if (stopped || !map.isStyleLoaded()) return

    const generation = ++styleGeneration

    try {
      const customIcon = await getOwnIcon()

      if (
        stopped ||
        generation !== styleGeneration ||
        !map.isStyleLoaded()
      ) {
        return
      }

      createSource()

      if (!map.hasImage(ICON)) {
        if (customIcon) {
          map.addImage(ICON, customIcon, {
            pixelRatio: 2.5,
          })

          console.info('[ATLAS] Custom airport icon registered.')
        } else {
          map.addImage(ICON, airportIcon(), {
            pixelRatio: 2.5,
            sdf: true,
          })

          console.info('[ATLAS] Using built-in airport icon.')
        }
      }

      addAirportLayers()
      updateSource()
      refreshLabels()
    } catch (error) {
      console.error('[ATLAS] Airport layer initialization failed:', error)
    }
  }

  // ------------------------------------------------
  // MAP MOVEMENT
  // ------------------------------------------------

  function onMove() {
    if (timer !== undefined) {
      window.clearTimeout(timer)
    }

    timer = window.setTimeout(() => {
      timer = undefined
      refreshLabels()
    }, 150)
  }

  function onStyleLoad() {
    void initializeStyle()
  }

  map.on('moveend', onMove)
  map.on('resize', onMove)
  map.on('style.load', onStyleLoad)

  // Handle a map whose style is already loaded.
  if (map.isStyleLoaded()) {
    void initializeStyle()
  }

  // ------------------------------------------------
  // LOAD AIRPORT DATA
  // ------------------------------------------------

  void loadFile().then((file) => {
    if (!file || stopped) return

    airports = file.airports
      .filter((row) => (
        Array.isArray(row) &&
        typeof row[0] === 'string' &&
        typeof row[1] === 'string' &&
        typeof row[2] === 'string' &&
        validCoordinates(row[3], row[4]) &&
        Number.isInteger(row[5]) &&
        row[5] >= 0 &&
        row[5] <= 2
      ))
      .map(([icao, iata, name, lat, lon, rank]) => ({
        icao,
        iata,
        name,
        lat,
        lon,
        rank,
      }))

    // Larger airports first.
    airports.sort((a, b) => a.rank - b.rank)

    runways = file.runways ?? {}

    if (map.isStyleLoaded() && map.getSource(SOURCE)) {
      updateSource()
    }

    refreshLabels()

    console.info(
      `[ATLAS] Loaded ${airports.length} airports.`,
    )
  })

  // ------------------------------------------------
  // NEAREST AIRPORT LOOKUP
  // ------------------------------------------------

  function nearest(
    lat: number,
    lon: number,
    maxNm: number,
  ): Airport | undefined {
    if (
      !validCoordinates(lat, lon) ||
      !Number.isFinite(maxNm) ||
      maxNm < 0
    ) {
      return undefined
    }

    let best: Airport | undefined
    let bestDistance = maxNm

    const here = { lat, lon }

    // Approximate bounding box in nautical miles.
    const latDelta = maxNm / 60

    const cosLat = Math.max(
      Math.abs(Math.cos(lat * RAD)),
      0.01,
    )

    const lonDelta = Math.min(
      180,
      maxNm / (60 * cosLat),
    )

    for (const airport of airports) {
      if (Math.abs(airport.lat - lat) > latDelta) {
        continue
      }

      if (
        longitudeDifference(airport.lon, lon) > lonDelta
      ) {
        continue
      }

      const distance = distanceNm(here, airport)

      if (distance <= bestDistance) {
        best = airport
        bestDistance = distance
      }
    }

    return best
  }

  // ------------------------------------------------
  // TAKEOFF RUNWAY MATCHING
  // ------------------------------------------------

  function takeoffOnRunway<T extends number[]>(
    points: T[],
  ): T[] | undefined {
    if (points.length < 2) return undefined

    const first = points[0]

    if (!first || !validCoordinates(first[1], first[0])) {
      return undefined
    }

    const p0 = {
      lat: first[1],
      lon: first[0],
    }

    const airport = nearest(
      p0.lat,
      p0.lon,
      5,
    )

    const airportRunways =
      airport && runways[airport.icao]

    if (!airport || !airportRunways?.length) {
      return undefined
    }

    // Find a point sufficiently far from the starting location.
    let j = 1

    while (j < points.length) {
      const point = points[j]

      if (
        distanceNm(p0, {
          lat: point[1],
          lon: point[0],
        }) >= 2
      ) {
        break
      }

      j++
    }

    if (j >= points.length) {
      return undefined
    }

    const heading = bearingDeg(
      p0,
      {
        lat: points[j][1],
        lon: points[j][0],
      },
    )

    let best:
      | {
          from: [number, number]
          to: [number, number]
          diff: number
        }
      | undefined

    // Test both directions of every runway.
    for (const [lat1, lon1, lat2, lon2] of airportRunways) {
      const directions: Array<
        [[number, number], [number, number]]
      > = [
        [
          [lon1, lat1],
          [lon2, lat2],
        ],
        [
          [lon2, lat2],
          [lon1, lat1],
        ],
      ]

      for (const [from, to] of directions) {
        const runwayHeading = bearingDeg(
          {
            lat: from[1],
            lon: from[0],
          },
          {
            lat: to[1],
            lon: to[0],
          },
        )

        const diff = Math.abs(
          ((runwayHeading - heading + 540) % 360) - 180,
        )

        if (!best || diff < best.diff) {
          best = {
            from,
            to,
            diff,
          }
        }
      }
    }

    // Reject a runway if its direction differs too much.
    if (!best || best.diff > 60) {
      return undefined
    }

    // Skip points still close to the runway's far end.
    let k = 1

    while (k < points.length) {
      const point = points[k]

      if (
        distanceNm(
          {
            lat: best.to[1],
            lon: best.to[0],
          },
          {
            lat: point[1],
            lon: point[0],
          },
        ) >= 2.5
      ) {
        break
      }

      k++
    }

    // Preserve the coordinate dimensions of original points.
    const pad = (point: [number, number]): T => [
      point[0],
      point[1],
      ...points[0].slice(2).map(() => 0),
    ] as T

    return [
      pad(best.from),
      pad(best.to),
      ...points.slice(k),
    ]
  }

  // ------------------------------------------------
  // DESTROY
  // ------------------------------------------------

  function destroy() {
    if (stopped) return

    stopped = true
    styleGeneration++

    if (timer !== undefined) {
      window.clearTimeout(timer)
      timer = undefined
    }

    map.off('moveend', onMove)
    map.off('resize', onMove)
    map.off('style.load', onStyleLoad)

    // Remove airport labels.
    for (const marker of labels.values()) {
      marker.remove()
    }

    labels.clear()

    // Remove map resources if the style is available.
    if (map.isStyleLoaded()) {
      for (const layer of [...LAYERS].reverse()) {
        if (map.getLayer(layer.id)) {
          map.removeLayer(layer.id)
        }
      }

      if (map.getSource(SOURCE)) {
        map.removeSource(SOURCE)
      }

      if (map.hasImage(ICON)) {
        map.removeImage(ICON)
      }
    }
  }

  return {
    nearest,
    takeoffOnRunway,
    destroy,
  }
}
