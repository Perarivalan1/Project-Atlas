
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
  elevFt?: number | null,
  city?: string,
  country?: string,
]

export interface Airport {
  icao: string
  iata: string
  name: string
  lat: number
  lon: number
  rank: number // 0 large, 1 medium, 2 small
  elevFt: number | null
  city: string
  country: string // ISO code, e.g. "IN"
}

/** [lat1, lon1, lat2, lon2, endA, endB, lengthFt, surface]: the last four may be missing in older data files */
type RunwayRow = [number, number, number, number, string?, string?, (number | null)?, string?]

export interface Runway {
  from: [number, number] // [lon, lat]
  to: [number, number]
  endA: string
  endB: string
  lengthFt: number | null
  surface: string
}

interface AirportFile {
  airports: AirportRow[]
  runways: Record<string, RunwayRow[]>
}

const SOURCE = 'atlas-airports'
const ICON = 'atlas-airport'
const RUNWAY_SOURCE = 'atlas-runways'
const RUNWAY_LAYER = 'atlas-runways-line'
const BUSY_LAYER = 'atlas-airports-busy'
const CSS_ID = 'atlas-airport-style'
const RUNWAY_LABEL_ZOOM = 11.5
const MAX_RUNWAY_LABELS = 80

// Label look: bold monospace IATA/ICAO pill + crisp full airport name with high legibility over dark maps
const CSS = `
.atlas-ap{display:flex;align-items:center;gap:6px;pointer-events:none;white-space:nowrap;filter:drop-shadow(0 2px 6px rgba(0,0,0,.85))}
.atlas-ap-code{font:700 10px/1 "JetBrains Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace;letter-spacing:.1em;color:#e0f2fe;padding:3.5px 6px 3px;border:1px solid rgba(56,189,248,.65);border-radius:5px;background:rgba(6,14,24,.88);box-shadow:0 0 10px rgba(56,189,248,.22)}
.atlas-ap-name{font:600 11.5px/1.15 "Inter",system-ui,sans-serif;letter-spacing:.01em;color:#f1f5f9;text-shadow:0 1px 4px rgba(0,0,0,.95),0 0 10px rgba(0,0,0,.7)}
.atlas-ap.r0 .atlas-ap-code{font-size:10.5px;color:#fff;border-color:rgba(56,189,248,.85);background:rgba(7,22,38,.92)}
.atlas-ap.r0 .atlas-ap-name{font-size:12.5px;font-weight:700;color:#ffffff}
.atlas-ap.r2 .atlas-ap-code{font-size:9px;color:#bae6fd;border-color:rgba(56,189,248,.4);background:rgba(6,14,24,.8)}
.atlas-ap.r2 .atlas-ap-name{font-size:10px;font-weight:500;color:#cbd5e1}
.atlas-rwy{pointer-events:none;font:700 9.5px/1 "JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;letter-spacing:.08em;color:#05101b;background:rgba(226,232,240,.95);padding:2.5px 5px;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,.5)}
`

const ICON_URLS = [
  '/airport-icon.png',
  '/airport-icon.svg',
]

// Default OFF (neat world view): airports appear only when closely zoomed in.
// Toggle ON: all airports display across the globe.
const LAYERS_CLOSE = [
  { id: 'atlas-airports-0', rank: 0, minzoom: 6.5 },
  { id: 'atlas-airports-1', rank: 1, minzoom: 8.5 },
  { id: 'atlas-airports-2', rank: 2, minzoom: 10.5 },
]
const LAYERS_ALL = [
  { id: 'atlas-airports-0', rank: 0, minzoom: 1.5 },
  { id: 'atlas-airports-1', rank: 1, minzoom: 4.5 },
  { id: 'atlas-airports-2', rank: 2, minzoom: 6.5 },
]
const LAYERS = LAYERS_CLOSE

// Airport names only appear when zoomed in closely on an airport.
const LABEL_MIN_ZOOM = [8.5, 9.8, 11.2]

const MAX_LABELS = 40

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

  /** The airport icon under a screen point, if any. */
  hit(point: { x: number; y: number }): Airport | undefined
  /** Airports matching a code (IATA/ICAO) or part of a name or city, best first. */
  search(query: string, limit?: number): Airport[]
  /** Runways of an airport (only those with known end positions). */
  runwaysOf(icao: string): Runway[]
  /** How many aircraft are near each airport right now; draws a ring around busy ones. */
  setBusy(counts: Map<string, number>): void
  /** Show all airports globally (true) or only when closely zoomed in (false). */
  setShowAll(on: boolean): void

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
  // The style JSON is loaded (sources may still be loading: adding layers already works then)
  const styleReady = () => {
    try {
      return Boolean(map.getStyle())
    } catch {
      return false
    }
  }
  let airports: Airport[] = []
  let byIcao = new Map<string, Airport>()
  let runways: AirportFile['runways'] = {}
  let busyPrev = new Map<string, number>()
  let busyPending: Map<string, number> | undefined
  if (!document.getElementById(CSS_ID)) {
    const style = document.createElement('style')
    style.id = CSS_ID
    style.textContent = CSS
    document.head.append(style)
  }

  let stopped = false
  let timer: number | undefined
  let styleGeneration = 0
  let showAll = false

  const labels = new Map<string, Marker>()
  const rwyLabels = new Map<string, Marker>()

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
      element.className = `atlas-ap r${airport.rank}`

      // a code chip when the airport has a real code (IATA, or a four-letter ICAO)
      const code = airport.iata || (/^[A-Z]{4}$/.test(airport.icao) ? airport.icao : '')
      if (code) {
        const chip = document.createElement('span')
        chip.className = 'atlas-ap-code'
        chip.textContent = code
        element.append(chip)
      }
      const nameEl = document.createElement('span')
      nameEl.className = 'atlas-ap-name'
      nameEl.textContent = airport.name // the official airport name, in full
      element.append(nameEl)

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

    // Runway numbers at the ends of the runways, only when really close
    const wantRwy = new Map<string, { lon: number; lat: number; text: string }>()
    if (zoom >= RUNWAY_LABEL_ZOOM) {
      for (const airport of wanted.values()) {
        for (const r of runwaysOf(airport.icao)) {
          if (r.endA) wantRwy.set(`${airport.icao}:${r.endA}`, { lon: r.from[0], lat: r.from[1], text: r.endA })
          if (r.endB) wantRwy.set(`${airport.icao}:${r.endB}`, { lon: r.to[0], lat: r.to[1], text: r.endB })
        }
        if (wantRwy.size >= MAX_RUNWAY_LABELS) break
      }
    }
    for (const [id, marker] of rwyLabels) {
      if (!wantRwy.has(id)) {
        marker.remove()
        rwyLabels.delete(id)
      }
    }
    for (const [id, r] of wantRwy) {
      if (rwyLabels.has(id)) continue
      const el = document.createElement('div')
      el.className = 'atlas-rwy'
      el.textContent = r.text
      rwyLabels.set(id, new Marker({ element: el }).setLngLat([r.lon, r.lat]).addTo(map))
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
      promoteId: 'icao', // lets feature-state (the traffic rings) address each airport
    })
  }

  function runwayData(): FeatureCollection {
    const features: Feature[] = []
    for (const airport of airports) {
      for (const r of runwaysOf(airport.icao)) {
        features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [r.from, r.to] } })
      }
    }
    return { type: 'FeatureCollection', features }
  }

  function createRunwaySource() {
    if (!map.getSource(RUNWAY_SOURCE)) map.addSource(RUNWAY_SOURCE, { type: 'geojson', data: runwayData() })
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
    if (!map.getLayer(RUNWAY_LAYER)) {
      map.addLayer({
        id: RUNWAY_LAYER,
        type: 'line',
        source: RUNWAY_SOURCE,
        minzoom: 8.5,
        layout: { 'line-cap': 'butt' },
        paint: {
          'line-color': '#dfeaf2',
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 8.5, 0.5, 11, 0.9],
          'line-width': ['interpolate', ['linear'], ['zoom'], 8.5, 1, 12, 3, 15, 9, 17, 24],
        },
      })
    }
    // Ring around airports with aircraft nearby: bigger ring, more traffic
    if (!map.getLayer(BUSY_LAYER)) {
      map.addLayer({
        id: BUSY_LAYER,
        type: 'circle',
        source: SOURCE,
        minzoom: showAll ? 2.5 : 6.0,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['coalesce', ['feature-state', 'busy'], 0], 0, 0, 1, 10, 4, 15, 12, 22, 30, 30],
          'circle-color': 'rgba(56,189,248,0.16)',
          'circle-stroke-color': '#38bdf8',
          'circle-stroke-width': 1.4,
          'circle-stroke-opacity': 0.85,
          'circle-pitch-alignment': 'viewport',
        },
      })
    }
    const activeLayers = showAll ? LAYERS_ALL : LAYERS_CLOSE
    for (const layer of activeLayers) {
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
            2, 0.42,
            5, 0.58,
            8, 0.82,
            11, 1.05,
            14, 1.25,
          ],

          'icon-allow-overlap': true,
          'icon-ignore-placement': true,

          'icon-rotation-alignment': 'viewport',
          'icon-pitch-alignment': 'viewport',
        },

        paint: {
          'icon-opacity': 1,
          'icon-color': '#7dd3fc', // tints the built-in icon; custom PNG keeps its own colours
        },
      })
    }
  }

  // ------------------------------------------------
  // INITIALIZE MAP STYLE
  // ------------------------------------------------

  async function initializeStyle() {
    if (stopped || !styleReady()) return

    const generation = ++styleGeneration

    try {
      const customIcon = await getOwnIcon()

      if (
        stopped ||
        generation !== styleGeneration ||
        !styleReady()
      ) {
        return
      }

      createSource()
      createRunwaySource()

      if (!map.hasImage(ICON)) {
        if (customIcon) {
          map.addImage(ICON, customIcon, {
            pixelRatio: 2.25,
          })

          console.info('[ATLAS] Custom airport icon registered.')
        } else {
          map.addImage(ICON, airportIcon(), {
            pixelRatio: 2.25,
            sdf: true,
          })

          console.info('[ATLAS] Using built-in airport icon.')
        }
      }

      addAirportLayers()
      updateSource()
      refreshLabels()
      if (busyPending) applyBusy(busyPending)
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
  if (styleReady()) {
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
      .map((row): Airport => ({
        icao: row[0],
        iata: row[1],
        name: row[2],
        lat: row[3],
        lon: row[4],
        rank: row[5],
        elevFt: typeof row[6] === 'number' ? row[6] : null,
        city: typeof row[7] === 'string' ? row[7] : '',
        country: typeof row[8] === 'string' ? row[8] : '',
      }))
    byIcao = new Map(airports.map((a) => [a.icao, a]))

    // Larger airports first.
    airports.sort((a, b) => a.rank - b.rank)

    runways = file.runways ?? {}

    if (styleReady() && map.getSource(SOURCE)) {
      updateSource()
      map.getSource<GeoJSONSource>(RUNWAY_SOURCE)?.setData(runwayData())
    }

    refreshLabels()

    console.info(
      `[ATLAS] Loaded ${airports.length} airports.`,
    )
  })

  // ------------------------------------------------
  // RUNWAYS, SEARCH, CLICKS, TRAFFIC RINGS
  // ------------------------------------------------

  const runwayCache = new Map<string, Runway[]>()

  function runwaysOf(icao: string): Runway[] {
    let list = runwayCache.get(icao)
    if (list) return list
    list = (runways[icao] ?? []).map((r) => ({
      from: [r[1], r[0]] as [number, number],
      to: [r[3], r[2]] as [number, number],
      endA: r[4] ?? '',
      endB: r[5] ?? '',
      lengthFt: r[6] ?? null,
      surface: r[7] ?? '',
    }))
    if (airports.length) runwayCache.set(icao, list)
    return list
  }

  function hit(point: { x: number; y: number }): Airport | undefined {
    const ids = LAYERS.map((l) => l.id).filter((id) => map.getLayer(id))
    if (!ids.length) return undefined
    const box: [[number, number], [number, number]] = [
      [point.x - 11, point.y - 11],
      [point.x + 11, point.y + 11],
    ]
    const found = map.queryRenderedFeatures(box, { layers: ids })
    let best: Airport | undefined
    for (const f of found) {
      const a = byIcao.get(String(f.properties?.icao))
      if (a && (!best || a.rank < best.rank)) best = a
    }
    return best
  }

  function search(query: string, limit = 5): Airport[] {
    const q = query.trim().toUpperCase()
    if (q.length < 2) return []
    const exact = airports.filter((a) => a.iata === q || a.icao === q)
    if (exact.length) return exact.slice(0, limit)
    const lower = q.toLowerCase()
    return airports
      .filter((a) => a.name.toLowerCase().includes(lower) || a.city.toLowerCase().includes(lower))
      .sort((a, b) => a.rank - b.rank || a.name.length - b.name.length)
      .slice(0, limit)
  }

  function applyBusy(counts: Map<string, number>) {
    if (!map.getSource(SOURCE)) {
      busyPending = counts
      return
    }
    busyPending = counts
    for (const [icao, n] of counts) {
      if (busyPrev.get(icao) !== n) map.setFeatureState({ source: SOURCE, id: icao }, { busy: n })
    }
    for (const icao of busyPrev.keys()) if (!counts.has(icao)) map.setFeatureState({ source: SOURCE, id: icao }, { busy: 0 })
    busyPrev = counts
  }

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
    for (const marker of rwyLabels.values()) marker.remove()
    rwyLabels.clear()
    document.getElementById(CSS_ID)?.remove()

    // Remove map resources if the style is available.
    if (styleReady()) {
      for (const layer of [...LAYERS].reverse()) {
        if (map.getLayer(layer.id)) {
          map.removeLayer(layer.id)
        }
      }

      for (const id of [BUSY_LAYER, RUNWAY_LAYER]) if (map.getLayer(id)) map.removeLayer(id)
      if (map.getSource(SOURCE)) {
        map.removeSource(SOURCE)
      }
      if (map.getSource(RUNWAY_SOURCE)) map.removeSource(RUNWAY_SOURCE)

      if (map.hasImage(ICON)) {
        map.removeImage(ICON)
      }
    }
  }

  return {
    nearest,
    takeoffOnRunway,
    hit,
    search,
    runwaysOf,
    setBusy: applyBusy,
    setShowAll(on: boolean) {
      showAll = on
      if (styleReady()) {
        const activeLayers = on ? LAYERS_ALL : LAYERS_CLOSE
        for (const layer of activeLayers) {
          if (map.getLayer(layer.id)) map.setLayerZoomRange(layer.id, layer.minzoom, 24)
        }
        if (map.getLayer(BUSY_LAYER)) map.setLayerZoomRange(BUSY_LAYER, on ? 2.5 : 6.0, 24)
      }
      refreshLabels()
    },
    destroy,
  }
}
