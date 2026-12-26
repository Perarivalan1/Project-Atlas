// Live flight layer for the ATLAS globe. Positions come from /api/flights/world (see
// server/flightsApi.ts), the aircraft around the map centre from adsb.lol, loaded again when you move the map far away.
// Aircraft are drawn as one MapLibre symbol layer, never as per-aircraft DOM elements,
// and only those on the visible side of the globe are handed to the map.
// Selecting an aircraft loads its route, photo and flown track and draws its path.
import type { Feature, FeatureCollection } from 'geojson'
import { Marker, Popup, type ExpressionSpecification, type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl'
import { mountAirports, type Airport } from './flightAirports'
import { createImmersive, type ImmersiveFrame } from './flightImmersive'
import { createAirportPanel, type AirportCardData, type BoardRow, type TrafficRow, type WeatherView } from './flightAirportPanel'
import { createDetailPanel, type DetailData, type DetailStat } from './flightDetail'
import { RAD, bearingDeg, clampLat, crossTrackNm, distanceNm, formatDuration, greatCircle, splitAtAntimeridian, wrapLon } from './flightGeo'
import { createFlightHud, type Dot } from './flightHud'

const API = '/api/flights'
const ID = 'flights'
const RING_ID = 'flights-selected'
// Below this zoom the map shows a big part of the world, so 7 overlapping areas are loaded; above it just 1
const WIDE_BELOW_ZOOM = 5
const PATH_SOURCE = 'atlas-flight-path'
const FLOWN_LAYER = 'atlas-flight-flown'
const HEAD_LAYER = 'atlas-flight-head'
const TRAIL_SOURCE = 'atlas-flight-trail'

// Track colour by altitude in feet (like adsb.lol): low = orange, then yellow, green, cyan, blue, purple
const ALT_STOPS: Array<[number, string]> = [
  [0, '#ff5a1f'],
  [1000, '#ff9500'],
  [2500, '#ffd60a'],
  [5000, '#a6e22e'],
  [8000, '#2ee66b'],
  [12000, '#1de9d0'],
  [20000, '#18b4ff'],
  [30000, '#6a6bff'],
  [40000, '#e040fb'],
]
const ALT_COLOR = ['interpolate', ['linear'], ['get', 'alt'], ...ALT_STOPS.flat()] as unknown as ExpressionSpecification
const ESTIMATE_LAYER = 'atlas-flight-estimate'

const MAX_POSITION_AGE_S = 180 // ignore reports that were already old when received
const KEEP_MS = 10 * 60_000 // stop drawing data older than this
const BLEND_MS = 2000 // glide from the old estimate to a fresh report instead of jumping
const MAX_BACKOFF_MS = 15 * 60_000
const SMOOTH_ZOOM = 6 // from this zoom on (and with few aircraft in view) icons are redrawn ~30 times a second
const SMOOTH_MAX_AIRCRAFT = 600
const SMOOTH_FRAME_MS = 33

export interface FlightStatus {
  count: number
  error: string | null
}

type WorldRow = [
  hex: string,
  callsign: string,
  lat: number,
  lon: number,
  altFt: number | null,
  onGround: 0 | 1,
  gsKt: number | null,
  track: number | null,
  vrFpm: number | null,
  squawk: string | null,
  source: string | null,
  ageS: number,
  country: string,
]

type AircraftCategory = 'commercial' | 'cargo' | 'military' | 'private' | 'unknown'

interface Aircraft {
  hex: string
  callsign?: string
  country?: string
  lat: number
  lon: number
  alt: number | 'ground' | null
  gs?: number
  track?: number
  vr?: number
  squawk?: string
  src?: string
}

/** An aircraft plus the moment its position was measured and a short glide offset. */
interface Tracked extends Aircraft {
  category: AircraftCategory
  reportedAt: number
  bx: number // offset in degrees that fades to zero after a refresh
  by: number
  bAt: number
}

interface ApiError {
  kind: string
  message: string
  retryAfter?: number
}

interface WorldBody {
  rows?: WorldRow[]
  ageMs: number
  stale: boolean
  error?: ApiError
  center?: { lat: number; lon: number }
  provider?: string
}

interface AirportInfo {
  iata?: string
  icao?: string
  name: string
  city?: string
  country?: string
  lat: number
  lon: number
}

interface RouteInfo {
  flightNumber?: string
  airline?: { name: string; iata?: string; icao?: string; country?: string }
  origin: AirportInfo
  destination: AirportInfo
}

interface AircraftInfo {
  registration?: string
  type?: string
  icaoType?: string
  manufacturer?: string
  owner?: string
  ownerCountry?: string
  photo?: string
  photoThumb?: string
}

interface RouteBody {
  aircraft: AircraftInfo | null
  route: RouteInfo | null
  partial: boolean
}

interface TrackBody {
  track: { points: Array<[lat: number, lon: number, time: number, altFt: number | null]>; takeoff?: boolean } | null
  source?: string
}

interface MetarBody {
  metar: {
    raw: string
    time: number | null
    tempC: number | null
    dewC: number | null
    windDir: number | 'VRB' | null
    windKt: number | null
    gustKt: number | null
    visibility: string | null
    qnhHpa: number | null
    category: string | null
    clouds: Array<{ cover: string; baseFt: number | null }>
  } | null
}

interface RoutesBody {
  routes: Record<string, RouteInfo | null>
}

interface PhotosBody {
  photos: Array<{ url: string; page: string; credit: string; kind: 'exact' | 'similar' }>
}

class RequestError extends Error {
  readonly retryAfter: number | undefined
  constructor(message: string, retryAfter?: number) {
    super(message)
    this.retryAfter = retryAfter
  }
}

const ICONS: Record<AircraftCategory, string> = {
  commercial: 'atlas-plane-commercial',
  cargo: 'atlas-plane-cargo',
  military: 'atlas-plane-military',
  private: 'atlas-plane-private',
  unknown: 'atlas-plane-unknown',
}

/**
 * Conservative callsign-only classification. adsb.lol rows carry no operator, so this is a visual hint rather than verified identity.
 */
function classifyAircraft(callsign?: string): AircraftCategory {
  const value = callsign?.trim().toUpperCase().replace(/\s+/g, '')
  if (!value) return 'unknown'

  // Common cargo / parcel operators. Callsign prefixes are not a guarantee of role.
  if (/^(FDX|UPS|DHL|GTI|ABR|BOX|CLX|QY|5X|BCS|TAY|MPH|CKS|PAC|SQC|GEC|ADB|AJT|NPT|RZO)/.test(value)) {
    return 'cargo'
  }

  // A deliberately short list of recognisable military/government callsign families.
  if (/^(RCH|REACH|SAM|SPAR|DUKE|NAVY|EVAC|TOPCAT|ASCOT|RRR|FAF|IAM|CNV|IAF)/.test(value)) {
    return 'military'
  }

  // Common registration formats; not every private aircraft uses one of these.
  if (/^(N[0-9][A-Z0-9]{1,5}|G[A-Z]{4}|C[FGI]-[A-Z0-9]{3,5}|VH-[A-Z]{3}|OE-[A-Z]{3}|D-[A-Z]{4}|F-[A-Z]{4})$/.test(value)) {
    return 'private'
  }

  // Airline-style three-letter designator followed by a flight number.
  if (/^[A-Z]{3}[0-9]{1,5}[A-Z]?$/.test(value)) return 'commercial'
  return 'unknown'
}

/** Draw a compact top-down SDF silhouette. All icons share a north-facing orientation. */
const AIRCRAFT_PATHS: Record<AircraftCategory, string> = {
  commercial: 'M32 3C34 3 35.5 7 35.5 12L35.5 24L58 40L58 45L35.5 38L35.5 50L42 55L42 60L32 57L22 60L22 55L28.5 50L28.5 38L6 45L6 40L28.5 24L28.5 12C28.5 7 30 3 32 3Z',
  cargo: 'M32 2C35 2 36.5 7 36.5 13L36.5 25L61 39L61 46L36.5 39L36.5 51L44 55L44 61L32 58L20 61L20 55L27.5 51L27.5 39L3 46L3 39L27.5 25L27.5 13C27.5 7 29 2 32 2Z',
  military: 'M32 3L36 20L60 39L60 44L36 36L34 48L43 57L43 60L32 56L21 60L21 57L30 48L28 36L4 44L4 39L28 20Z',
  private: 'M32 7C34 7 35 10 35 14L35 26L52 38L52 42L35 37L35 49L40 54L40 58L32 56L24 58L24 54L29 49L29 37L12 42L12 38L29 26L29 14C29 10 30 7 32 7Z',
  unknown: 'M32 4C34 4 35 8 35 13L35 25L57 40L57 45L35 38L35 50L41 55L41 60L32 57L23 60L23 55L29 50L29 38L7 45L7 40L29 25L29 13C29 8 30 4 32 4Z',
}

function aircraftIcon(category: AircraftCategory): ImageData {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')!
  context.fillStyle = '#ffffff'
  context.fill(new Path2D(AIRCRAFT_PATHS[category]))
  return context.getImageData(0, 0, size, size)
}

/** Dead-reckoned position from the last measurement (an estimate, not a new report). */
function dead(a: Tracked, now: number): [number, number] {
  if (a.alt === 'ground' || a.gs === undefined || a.track === undefined) return [a.lon, a.lat]
  const seconds = Math.min((now - a.reportedAt) / 1000, KEEP_MS / 1000)
  const deg = (a.gs * seconds) / 3600 / 60 // 1 degree of latitude = 60 nm
  const heading = a.track * RAD
  const lat = a.lat + deg * Math.cos(heading)
  const lon = a.lon + (deg * Math.sin(heading)) / Math.max(Math.cos(a.lat * RAD), 0.05)
  return [wrapLon(lon), clampLat(lat)]
}

/** Where the icon is drawn: the estimate plus the fading glide offset. */
function shown(a: Tracked, now: number): [number, number] {
  const [lon, lat] = dead(a, now)
  const k = a.bAt ? 1 - Math.min(1, (now - a.bAt) / BLEND_MS) : 0
  return k > 0 ? [wrapLon(lon + a.bx * k), clampLat(lat + a.by * k)] : [lon, lat]
}

const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`
}
const compass = (deg: number) => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(deg / 22.5) % 16]
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false })
const every = (ms: number) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)
const label = (a: Aircraft) => a.callsign ?? a.hex.toUpperCase()
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }

/** Call after the map has loaded. Returns a function that removes everything it added. */
export function addLiveFlights(map: MapLibreMap, onStatus?: (s: FlightStatus) => void): () => void {
  let aircraft = new Map<string, Tracked>()
  let extra: Tracked | undefined // the selected aircraft after it dropped out of the latest snapshot
  let selected: string | undefined
  let enabled = true
  let busy = false
  let stopped = false
  let pollMs = 30_000
  let regionWide = true
  let provider = 'adsb.lol' // who sent the latest positions (adsb.fi only while adsb.lol refuses)
  let regionCenter: { lat: number; lon: number } | undefined
  let dataAt = 0 // when the shown snapshot was fetched upstream
  let lastError: string | null = null
  let fails = 0
  let nextAllowedAt = 0
  let lastAttemptAt = 0
  let shownCount = 0
  let drawTimer: number | undefined
  // The selected aircraft is drawn as a map marker that is moved on every animation frame.
  // Updating a GeoJSON source goes through a web worker and tile reload, which can only deliver
  // a few new positions per second, so it can't be smooth when zoomed far in.
  let marker: Marker | undefined
  let markerCategory: AircraftCategory | undefined
  let markerFrame = 0
  let moveTimer: number | undefined
  let lastHover = 0
  let hoverHex: string | undefined
  const abort = new AbortController()

  // Details of the selected aircraft
  let detailAbort: AbortController | undefined
  let info: RouteBody | undefined
  let infoState: 'idle' | 'loading' | 'done' | 'error' = 'idle'
  let infoError: string | undefined
  let track: Array<[number, number, number, number]> | undefined // saved path, [lon, lat, time s, altitude ft]
  // Every position this page has received per aircraft, [lon, lat, time s], so the line already
  // has a history when you click a plane.
  const history = new Map<string, Array<[number, number, number, number]>>()
  let commonsPhotos: Array<{ url: string; page: string; credit: string; kind: 'exact' | 'similar' }> = []
  let photosRequested = false
  let trackTakeoff = false
  let estimateDrawn = false
  let trackLineKey = ''
  let trackLineCache: Array<[number, number, number]> = []
  let trailKey = ''
  let trailPts: Array<[number, number, number]> = [] // the drawn path [lon, lat, altitude ft], also used by the 3D view
  // The 3D view stays on for the next aircraft too, until it is closed
  const WANTS_3D_KEY = 'atlas-3d-view'
  let wants3d = false
  try {
    wants3d = localStorage.getItem(WANTS_3D_KEY) === '1'
  } catch {
    // storage can be blocked: the view then simply starts closed
  }
  // Selected airport (card with weather, nearby traffic, board, runways)
  let airportSel: Airport | undefined
  let airportAbort: AbortController | undefined
  let metarState: 'loading' | 'ok' | 'none' | 'error' = 'loading'
  let metarData: MetarBody['metar'] = null
  let metarError = ''
  const routeCache = new Map<string, RouteInfo | null>()
  let routesState: 'idle' | 'loading' | 'ok' | 'error' = 'idle'
  let routesError = ''
  let routesKey = ''
  let routesAt = 0

  const everything = (): Tracked[] => (extra && !aircraft.has(extra.hex) ? [...aircraft.values(), extra] : [...aircraft.values()])
  const find = (hex: string | undefined) => (hex ? (aircraft.get(hex) ?? (extra?.hex === hex ? extra : undefined)) : undefined)

  // ---- map layers ----
  // Path and airport markers first, so aircraft icons are drawn on top of them.
  const airports = mountAirports(map)
  map.addSource(PATH_SOURCE, { type: 'geojson', data: EMPTY })
  map.addLayer({
    id: ESTIMATE_LAYER,
    type: 'line',
    source: PATH_SOURCE,
    filter: ['==', ['get', 'kind'], 'estimate'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#55c8ff', 'line-width': 1.8, 'line-opacity': 0.6, 'line-dasharray': [1, 2.2] },
  })
  map.addSource(TRAIL_SOURCE, { type: 'geojson', data: EMPTY })
  const trailPaint = { 'line-color': ALT_COLOR, 'line-width': 3, 'line-opacity': 1 }
  map.addLayer({ id: FLOWN_LAYER, type: 'line', source: TRAIL_SOURCE, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: trailPaint })
  map.addLayer({
    id: HEAD_LAYER,
    type: 'line',
    source: PATH_SOURCE,
    filter: ['==', ['get', 'kind'], 'flown'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: trailPaint,
  })

  for (const category of Object.keys(ICONS) as AircraftCategory[]) {
    const imageId = ICONS[category]
    if (!map.hasImage(imageId)) map.addImage(imageId, aircraftIcon(category), { pixelRatio: 2, sdf: true })
  }
  map.addSource(ID, {
    type: 'geojson',
    data: EMPTY,
    attribution:
      '<a href="https://adsb.lol" target="_blank" rel="noreferrer">adsb.lol</a>',
  })
  const sizeFor = (base: number) =>
    [
      '*',
      base,
      ['match', ['get', 'category'], 'cargo', 1.12, 'military', 0.92, 'private', 0.76, 'unknown', 0.88, 1],
    ] as unknown as ExpressionSpecification
  map.addLayer({
    id: ID,
    type: 'symbol',
    source: ID,
    layout: {
      'icon-image': ['get', 'icon'],
      // Zoom must be the input to the top-level expression in MapLibre, so the
      // category multiplier is applied inside each zoom stop.
      'icon-size': ['interpolate', ['linear'], ['zoom'], 1, sizeFor(0.34), 4, sizeFor(0.52), 9, sizeFor(0.78), 13, sizeFor(1.08)],
      'icon-rotate': ['get', 'track'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'symbol-sort-key': ['case', ['get', 'selected'], 1, 0],
    },
    paint: {
      'icon-color': [
        'case',
        ['get', 'selected'],
        '#ffffff',
        ['get', 'stale'],
        '#6b7886',
        [
          'match',
          ['get', 'category'],
          'commercial',
          '#22d3ee',
          'cargo',
          '#ffab1a',
          'military',
          '#ff4560',
          'private',
          '#b6f23a',
          '#9aa8b6',
        ],
      ],
      'icon-opacity': ['case', ['get', 'stale'], 0.48, 1],
      'icon-halo-color': ['case', ['get', 'selected'], '#e040fb', '#020a14'],
      'icon-halo-width': ['case', ['get', 'selected'], 2.4, 1.6],
    },
  })
  map.addLayer({
    id: RING_ID,
    type: 'circle',
    source: ID,
    filter: ['==', ['get', 'selected'], true],
    paint: { 'circle-radius': 17, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#4cc9f0', 'circle-stroke-width': 1.5 },
  })
  const layers = [ESTIMATE_LAYER, FLOWN_LAYER, HEAD_LAYER, ID, RING_ID]

  const tip = new Popup({ closeButton: false, closeOnClick: false, offset: 14, className: 'atlas-flight-tip' })

  // ---- state shown in the HUD ----
  const feedStale = () => lastError !== null || Date.now() - dataAt > 2 * pollMs

  function uiState(): { dot: Dot; text: string; note: string | null } {
    const now = Date.now()
    const note = `Area around the map · every ${every(pollMs)}`
    if (!enabled) return { dot: 'grey', text: 'Off', note: null }
    if (lastError) {
      return { dot: 'red', text: dataAt ? `${lastError} · data is ${ago(now - dataAt).replace(' ago', '')} old` : lastError, note }
    }
    if (!dataAt) return { dot: 'grey', text: 'Connecting…', note }
    if (now - dataAt > 2 * pollMs) return { dot: 'yellow', text: `Delayed · last data ${ago(now - dataAt)}`, note }
    return { dot: 'green', text: 'Live', note }
  }

  // ---- selected-flight details panel ----
  const detail = createDetailPanel(map.getContainer(), () => select(undefined), () => undefined, () => openImmersive())
  const immersive = createImmersive(map.getContainer(), () => immersiveFrame(), () => closeImmersive())
  const airportPanel = createAirportPanel(map.getContainer(), () => selectAirport(undefined), (hex) => select(hex))

  // ---- airport card ----
  const regionNames = (() => {
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' })
    } catch {
      return undefined
    }
  })()
  const SURFACES: Record<string, string> = {
    ASP: 'Asphalt', ASPH: 'Asphalt', CON: 'Concrete', CONC: 'Concrete', GRS: 'Grass', GRASS: 'Grass', GRVL: 'Gravel', GRE: 'Gravel',
    TURF: 'Turf', DIRT: 'Dirt', SAND: 'Sand', WATER: 'Water', SNOW: 'Snow', ICE: 'Ice', COP: 'Composite', PEM: 'Partly concrete/asphalt',
  }
  const surfaceName = (code: string) => {
    const first = code.toUpperCase().split(/[-/]/)[0].trim()
    const hit = Object.keys(SURFACES).find((k) => first.startsWith(k.slice(0, 3)))
    return SURFACES[first] ?? (hit ? SURFACES[hit] : code ? code.toLowerCase() : '')
  }
  const COVER: Record<string, string> = { CLR: 'Clear', SKC: 'Clear', NSC: 'Clear', FEW: 'Few', SCT: 'Scattered', BKN: 'Broken', OVC: 'Overcast', VV: 'Sky obscured' }
  const portMatches = (p: AirportInfo, a: Airport) => (!!p.icao && p.icao === a.icao) || (!!p.iata && !!a.iata && p.iata === a.iata)

  interface Near {
    t: Tracked
    d: number
    kind: 'arriving' | 'departing' | 'ground' | 'nearby'
  }

  /** Aircraft within 25 nm of the airport, sorted into arriving / departing / on ground / nearby. A guess from heading, height and climb rate. */
  function nearAirport(ap: Airport): Near[] {
    const now = Date.now()
    const here = { lat: ap.lat, lon: ap.lon }
    const out: Near[] = []
    for (const t of everything()) {
      if (now - t.reportedAt > KEEP_MS) continue
      const p = shown(t, now)
      const d = distanceNm(here, { lat: p[1], lon: p[0] })
      if (d > 25) continue
      if (t.alt === 'ground') {
        if (d <= 4) out.push({ t, d, kind: 'ground' })
        continue
      }
      const alt = t.alt ?? 0
      const vr = t.vr ?? 0
      const toward = t.track === undefined ? 90 : Math.abs(((t.track - bearingDeg({ lat: p[1], lon: p[0] }, here) + 540) % 360) - 180)
      let kind: Near['kind'] = 'nearby'
      if (alt <= 12000 && toward < 70 && (vr < -200 || alt < 4000)) kind = 'arriving'
      else if (alt <= 12000 && toward > 110 && (vr > 200 || alt < 4000)) kind = 'departing'
      out.push({ t, d, kind })
    }
    return out.sort((x, y) => x.d - y.d)
  }

  function weatherView(): WeatherView | undefined {
    const m = metarData
    if (!m) return undefined
    const v: WeatherView = { raw: m.raw }
    if (m.category) v.category = m.category
    if (m.tempC !== null) v.temp = `${Math.round(m.tempC)}°C${m.dewC !== null ? ` · dew ${Math.round(m.dewC)}°` : ''}`
    if (m.windKt !== null) {
      v.wind =
        m.windKt === 0
          ? 'Calm'
          : `${m.windDir === 'VRB' ? 'Variable' : m.windDir === null ? '' : `${String(Math.round(m.windDir)).padStart(3, '0')}° `}${Math.round(m.windKt)} kt${m.gustKt ? ` G ${Math.round(m.gustKt)}` : ''}`.trim()
      if (typeof m.windDir === 'number' && m.windKt > 0) v.windFrom = m.windDir
    }
    if (m.visibility) v.visibility = `${m.visibility} mi`
    if (m.qnhHpa !== null) v.pressure = `${Math.round(m.qnhHpa)} hPa`
    if (m.clouds.length) {
      v.clouds = m.clouds
        .slice(0, 2)
        .map((c) => `${COVER[c.cover] ?? c.cover}${c.baseFt !== null ? ` ${c.baseFt.toLocaleString()} ft` : ''}`)
        .join(', ')
    }
    if (m.time !== null) v.age = `Observed ${ago(Date.now() - m.time * 1000)}`
    return v
  }

  function airportCard(): AirportCardData | null {
    const ap = airportSel
    if (!ap) return null
    const near = nearAirport(ap)
    const counts = { arriving: 0, departing: 0, ground: 0 }
    for (const n of near) if (n.kind !== 'nearby') counts[n.kind]++
    const STATUS = { arriving: 'Arriving', departing: 'Departing', ground: 'On ground', nearby: 'Nearby' } as const
    const traffic: TrafficRow[] = near.slice(0, 40).map(({ t, d, kind }) => ({
      hex: t.hex,
      label: label(t),
      status: STATUS[kind],
      detail: kind === 'ground' ? 'on ground' : `${Math.round(d)} nm · ${t.alt === null ? '?' : `${(t.alt as number).toLocaleString()} ft`}`,
    }))

    // Departures / arrivals: only aircraft whose callsign route really starts or ends here
    const departures: BoardRow[] = []
    const arrivals: BoardRow[] = []
    for (const { t, d, kind } of near) {
      const r = t.callsign ? routeCache.get(t.callsign.toUpperCase()) : undefined
      if (!r || !t.callsign) continue
      const flight = r.flightNumber ?? t.callsign
      const port = (p: AirportInfo) => `${p.iata ?? p.icao ?? ''} · ${p.city ?? p.name}`
      if (portMatches(r.origin, ap) && (kind === 'departing' || kind === 'ground')) {
        departures.push({ hex: t.hex, flight, place: port(r.destination), status: kind === 'ground' ? 'On ground' : `${t.alt === 'ground' ? '' : `${((t.alt as number | null) ?? 0).toLocaleString()} ft`}` })
      } else if (portMatches(r.destination, ap) && (kind === 'arriving' || kind === 'ground')) {
        arrivals.push({ hex: t.hex, flight, place: port(r.origin), status: kind === 'ground' ? 'Landed' : `${Math.round(d)} nm out` })
      }
    }

    const runways = [...airports.runwaysOf(ap.icao)]
      .map((r) => ({ r, len: r.lengthFt ?? Math.round(distanceNm({ lat: r.from[1], lon: r.from[0] }, { lat: r.to[1], lon: r.to[0] }) * 6076.12) }))
      .sort((a, b) => b.len - a.len)
      .map(({ r, len }) => ({
        ends: [r.endA, r.endB].filter(Boolean).join(' / ') || '—',
        size: `${len.toLocaleString()} ft · ${Math.round(len * 0.3048).toLocaleString()} m`,
        surface: surfaceName(r.surface),
      }))

    const country = (() => {
      try {
        return ap.country ? (regionNames?.of(ap.country) ?? ap.country) : ''
      } catch {
        return ap.country
      }
    })()
    const facts = [
      ...(ap.iata && /^[A-Z]{4}$/.test(ap.icao) ? [`ICAO ${ap.icao}`] : []),
      ...(ap.elevFt !== null ? [`${ap.elevFt.toLocaleString()} ft elevation`] : []),
      `${Math.abs(ap.lat).toFixed(3)}°${ap.lat >= 0 ? 'N' : 'S'} ${Math.abs(ap.lon).toFixed(3)}°${ap.lon >= 0 ? 'E' : 'W'}`,
    ]
    const view = weatherView()
    return {
      code: ap.iata || ap.icao,
      name: ap.name,
      place: [ap.city, country].filter(Boolean).join(', '),
      facts,
      weather: { state: metarState, message: metarError, ...(view ? { view } : {}) },
      counts,
      traffic,
      board: { state: routesState, message: routesError, departures, arrivals },
      runways,
      footer: 'Source: OurAirports · aviationweather.gov · adsb.lol · adsbdb',
    }
  }

  function selectAirport(ap: Airport | undefined, fly = false) {
    airportAbort?.abort()
    airportAbort = undefined
    airportSel = ap
    metarData = null
    metarError = ''
    routesState = 'idle'
    routesKey = ''
    routesAt = 0
    if (ap) {
      if (selected) select(undefined)
      if (fly) map.flyTo({ center: [ap.lon, ap.lat], zoom: Math.max(map.getZoom(), 10), duration: 1400, essential: true })
      const controller = new AbortController()
      airportAbort = controller
      if (/^[A-Z]{4}$/.test(ap.icao)) {
        metarState = 'loading'
        api<MetarBody>(`/metar?icao=${ap.icao}`, controller.signal)
          .then((b) => {
            if (airportSel !== ap) return
            metarData = b.metar
            metarState = b.metar ? 'ok' : 'none'
          })
          .catch((e: unknown) => {
            if (isAbort(e) || airportSel !== ap) return
            metarState = 'error'
            metarError = e instanceof Error ? e.message : 'Weather unavailable'
          })
          .finally(() => airportSel === ap && refreshUi())
      } else {
        metarState = 'none'
      }
    }
    refreshUi()
  }

  /** Looks up routes (by callsign) of the aircraft that look like they arrive or leave this airport. */
  function updateBoardRoutes() {
    const ap = airportSel
    const signal = airportAbort?.signal
    if (!ap || !signal || routesState === 'loading') return
    const cands = nearAirport(ap)
      .filter((n) => n.kind !== 'nearby' && n.t.callsign)
      .sort((a, b) => Number(a.kind === 'ground') - Number(b.kind === 'ground') || a.d - b.d)
      .map((n) => n.t.callsign!.toUpperCase())
    const need = [...new Set(cands)].filter((c) => !routeCache.has(c)).slice(0, 12)
    const key = need.join(',')
    if (!need.length) {
      if (routesState === 'idle') routesState = 'ok'
      return
    }
    if (key === routesKey && Date.now() - routesAt < 60_000) return
    routesKey = key
    routesAt = Date.now()
    routesState = 'loading'
    api<RoutesBody>(`/routes?cs=${encodeURIComponent(key)}`, signal)
      .then((b) => {
        if (airportSel !== ap) return
        for (const c of need) routeCache.set(c, b.routes[c] ?? null)
        routesState = 'ok'
      })
      .catch((e: unknown) => {
        if (isAbort(e) || airportSel !== ap) return
        routesState = 'error'
        routesError = e instanceof Error ? e.message : 'Routes unavailable'
      })
      .finally(() => airportSel === ap && refreshUi())
  }

  // ---- 3D view ----
  let trafficAt = 0
  let trafficCache: Array<[number, number, number]> = []
  let titleAt = 0
  let titleCache = { title: '', subtitle: '' }
  let pathAt = 0

  function openImmersive() {
    if (!selected) return
    wants3d = true
    try {
      localStorage.setItem(WANTS_3D_KEY, '1')
    } catch {
      // not saved
    }
    const a = find(selected)
    if (a) updatePath(a, Date.now())
    immersive.open()
  }

  function closeImmersive() {
    wants3d = false
    try {
      localStorage.setItem(WANTS_3D_KEY, '0')
    } catch {
      // not saved
    }
    immersive.close()
  }

  function immersiveFrame(): ImmersiveFrame | null {
    const a = find(selected)
    if (!a) return null
    const now = Date.now()
    const pos = shown(a, now)
    if (now - pathAt > 1000) {
      pathAt = now
      updatePath(a, now) // keeps the path up to date even when the map is zoomed far out
    }
    if (now - titleAt > 1000) {
      titleAt = now
      const d = detailData()
      titleCache = { title: d?.title ?? label(a), subtitle: d?.subtitle ?? '' }
    }
    if (now - trafficAt > 400) {
      trafficAt = now
      const out: Array<[number, number, number]> = []
      const cosLat = Math.max(0.2, Math.cos(pos[1] * RAD))
      for (const t of aircraft.values()) {
        if (t.hex === a.hex || out.length >= 400) continue
        if (Math.abs(t.lat - pos[1]) > 2.2 || Math.abs(((t.lon - pos[0] + 540) % 360) - 180) * cosLat > 2.2) continue
        out.push([t.lon, t.lat, t.alt === 'ground' ? 0 : (t.alt ?? 0)])
      }
      trafficCache = out
    }
    const rawRoute = info?.route ?? undefined
    const route = rawRoute && !routeMismatch(a, pos, rawRoute) ? rawRoute : undefined
    const port = (p: AirportInfo) => ({ code: p.iata ?? p.icao ?? '', lat: p.lat, lon: p.lon })
    return {
      hex: a.hex,
      title: titleCache.title,
      subtitle: titleCache.subtitle,
      lat: pos[1],
      lon: pos[0],
      altFt: a.alt === 'ground' ? 0 : (a.alt ?? 0),
      headingDeg: a.track ?? 0,
      vrFpm: a.vr ?? 0,
      gsKt: a.gs ?? 0,
      silhouette: AIRCRAFT_PATHS[a.category],
      trailKey: `${a.hex}:${trailKey}`,
      trail: trailPts,
      ...(route ? { origin: port(route.origin), destination: port(route.destination), remainingNm: distanceNm({ lat: pos[1], lon: pos[0] }, route.destination) } : {}),
      traffic: trafficCache,
    }
  }

  /** Counts low aircraft (on the ground or under 8,000 ft) near each airport for the traffic rings on the map. */
  function updateBusy() {
    const counts = new Map<string, number>()
    for (const t of aircraft.values()) {
      if (t.alt !== 'ground' && (t.alt === null || t.alt > 8000)) continue
      const ap = airports.nearest(t.lat, t.lon, 6)
      if (ap) counts.set(ap.icao, (counts.get(ap.icao) ?? 0) + 1)
    }
    airports.setBusy(counts)
  }

  /**
   * The route comes from a callsign lookup, and airlines reuse one callsign for several legs a
   * day. If the aircraft is plainly not on that route (flying away from the destination, or far
   * from the line between the airports) the route is not shown. Returns the reason, if any.
   */
  function routeMismatch(a: Tracked, pos: [number, number], route: RouteInfo | null | undefined): string | undefined {
    if (!route || a.alt === 'ground' || a.gs === undefined || a.gs < 150 || a.track === undefined) return undefined
    const here = { lat: pos[1], lon: pos[0] }
    const toDest = distanceNm(here, route.destination)
    const fromOrigin = distanceNm(here, route.origin)
    const length = distanceNm(route.origin, route.destination)
    if (toDest > 60 && fromOrigin > 40) {
      const diff = Math.abs(((a.track - bearingDeg(here, route.destination) + 540) % 360) - 180)
      if (diff > 100) return 'is flying away from'
      if (crossTrackNm(route.origin, route.destination, here) > Math.max(150, 0.3 * length)) return 'is far from the line to'
    }
    return undefined
  }

  function detailData(): DetailData | null {
    const a = find(selected)
    if (!a) return null
    const now = Date.now()
    const pos = shown(a, now)
    const rawRoute = info?.route ?? undefined
    const mismatch = routeMismatch(a, pos, rawRoute)
    const route = mismatch ? undefined : rawRoute
    const ac = info?.aircraft ?? undefined
    const stats: DetailStat[] = []
    const add = (label: string, value: string | undefined, extra: Partial<DetailStat> = {}) => {
      if (value !== undefined) stats.push({ label, value, ...extra })
    }
    const climbing = a.vr === undefined ? undefined : a.vr > 300 ? 'up' : a.vr < -300 ? 'down' : undefined
    add('Altitude', a.alt === 'ground' ? 'On ground' : a.alt === null ? undefined : `${a.alt.toLocaleString()} ft`, climbing ? { trend: climbing } : {})
    add('Ground speed', a.gs === undefined ? undefined : `${Math.round(a.gs)} kt`)
    add('Heading', a.track === undefined ? undefined : `${Math.round(a.track)}° ${compass(a.track)}`, a.track === undefined ? {} : { bearing: a.track })
    add('Vertical rate', a.vr === undefined ? undefined : `${a.vr > 0 ? '+' : ''}${Math.round(a.vr).toLocaleString()} ft/min`, climbing ? { trend: climbing } : {})
    add('Registration', ac?.registration)
    add('Aircraft', ac ? ([ac.manufacturer, ac.type].filter(Boolean).join(' ') || ac.icaoType) : undefined)
    add('Squawk', a.squawk)
    add('Registered in', ac?.ownerCountry ?? a.country)
    add('Updated', ago(now - a.reportedAt))
    add('Position', `${Math.abs(pos[1]).toFixed(2)}°${pos[1] >= 0 ? 'N' : 'S'} ${Math.abs(pos[0]).toFixed(2)}°${pos[0] >= 0 ? 'E' : 'W'}`)

    let routeBlock: Pick<DetailData, 'route' | 'routeMissing'>
    if (route) {
      const from = { lat: pos[1], lon: pos[0] }
      const toGo = distanceNm(from, route.destination)
      const total = distanceNm(route.origin, route.destination)
      const eta = a.gs !== undefined && a.gs >= 150 && a.alt !== 'ground' ? ` · about ${formatDuration(toGo / a.gs)}` : ''
      const port = (p: AirportInfo) => ({ code: p.iata ?? p.icao ?? '—', name: p.name, ...(p.city ? { city: p.city } : {}) })
      routeBlock = {
        route: {
          origin: port(route.origin),
          destination: port(route.destination),
          ...(total > 30 ? { progress: 1 - toGo / total } : {}),
          remaining: `${Math.round(toGo).toLocaleString()} nm to go${eta}`,
        },
      }
    } else {
      routeBlock = {
        routeMissing:
          infoState === 'loading'
            ? 'Looking up route…'
            : infoState === 'error'
              ? (infoError ?? 'Route lookup unavailable')
              : mismatch
                ? 'Route not shown: it does not match this aircraft'
                : a.callsign
                  ? 'No route on record for this callsign'
                  : 'No callsign, so no route lookup',
      }
    }

    // This exact aircraft first (Commons, found by registration), then adsbdb's photo, last a similar aircraft
    const photos: DetailData['photos'] = []
    const credit = (c: { credit: string }) => `${c.credit}, Wikimedia Commons`
    for (const c of commonsPhotos) if (c.kind === 'exact') photos.push({ url: c.url, credit: credit(c) })
    for (const url of [ac?.photo, ac?.photoThumb]) if (url && !photos.some((p) => p.url === url)) photos.push({ url, credit: 'airport-data.com' })
    for (const c of commonsPhotos) if (c.kind === 'similar') photos.push({ url: c.url, label: 'Similar aircraft, same airline', credit: credit(c) })
    const sources = [provider, 'adsbdb']
    const operator = rawRoute?.airline?.name ?? ac?.owner
    return {
      title: route?.flightNumber ?? label(a),
      ...(operator || ac ? { subtitle: [operator, ac?.type ?? ac?.icaoType].filter(Boolean).join(' · ') } : {}),
      photos,
      silhouette: AIRCRAFT_PATHS[a.category],
      ...routeBlock,
      stats,
      ...(estimateDrawn ? { note: 'The dotted line is an estimate' } : {}),
      footer: `Source: ${sources.join(' · ')}`,
    }
  }

  const hud = createFlightHud(map.getContainer(), {
    onToggle: (on) => setEnabled(on),
    onSearch: (q) => search(q),
    onClose: () => select(undefined),
  })

  function refreshUi() {
    const u = uiState()
    hud.setState({
      enabled,
      dot: u.dot,
      text: u.text,
      note: u.note,
      count: aircraft.size,
      shown: shownCount,
      updated: dataAt ? clock(dataAt) : null,
      source: provider,
    })
    detail.render(detailData())
    airportPanel.render(airportCard())
    onStatus?.({ count: aircraft.size, error: lastError })
  }

  // ---- flight path of the selected aircraft ----
  const line = (kind: string, parts: Array<Array<[number, number]>>): Feature => ({
    type: 'Feature',
    properties: { kind },
    geometry: { type: 'MultiLineString', coordinates: parts },
  })

  /**
   * The saved track as a drawable line. When it begins at takeoff, the start is drawn along the
   * runway of the airport it left from (an approximation: only the runway's position is real).
   */
  function trackLine(): Array<[number, number, number]> {
    const key = `${track?.length ?? 0}:${trackTakeoff}`
    if (key === trackLineKey) return trackLineCache
    trackLineKey = key
    const pts = (track ?? []).map(([lon, lat, , alt]) => [lon, lat, alt] as [number, number, number])
    trackLineCache = (trackTakeoff ? airports.takeoffOnRunway(pts) : undefined) ?? pts
    return trackLineCache
  }

  /** Cuts a list of [lon, lat, alt] into short pieces, each with its own altitude, for the coloured trail. */
  function colouredSegments(pts: Array<[number, number, number]>): Feature[] {
    const out: Feature[] = []
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      const alt = Math.round((a[2] + b[2]) / 2)
      for (const part of splitAtAntimeridian([[a[0], a[1]], [b[0], b[1]]])) {
        out.push({ type: 'Feature', properties: { alt }, geometry: { type: 'LineString', coordinates: part } })
      }
    }
    return out
  }

  /** The line from where the aircraft started to its current position, coloured by altitude. */
  function updatePath(a: Tracked, now: number) {
    const src = map.getSource<GeoJSONSource>(PATH_SOURCE)
    const trailSrc = map.getSource<GeoJSONSource>(TRAIL_SOURCE)
    if (!src || !trailSrc) return
    const cur = shown(a, now)
    const curAlt = a.alt === 'ground' ? 0 : (a.alt ?? 0)
    const seen = history.get(a.hex) ?? []
    // The saved track first, then positions this page has seen since then
    const after = track?.length ? track[track.length - 1][2] : 0
    const body = trackLine()
    const extra = seen.filter((p) => p[2] > after)
    const key = `${a.hex}:${trackLineKey}:${body.length}:${extra.length}`
    const last = (extra.length ? [extra[extra.length - 1][0], extra[extra.length - 1][1], extra[extra.length - 1][3]] : body[body.length - 1]) as
      | [number, number, number]
      | undefined
    if (key !== trailKey) {
      trailKey = key
      const all = [...body, ...extra.map((p) => [p[0], p[1], p[3]] as [number, number, number])]
      trailPts = all
      trailSrc.setData({ type: 'FeatureCollection', features: colouredSegments(all) })
    }
    // A short piece from the last known point to where the plane is drawn right now (moves every frame)
    const features: Feature[] = []
    if (last) {
      for (const part of splitAtAntimeridian([[last[0], last[1]], cur])) {
        features.push({ type: 'Feature', properties: { kind: 'flown', alt: Math.round((last[2] + curAlt) / 2) }, geometry: { type: 'LineString', coordinates: part } })
      }
    }
    // Real position data usually starts well after takeoff. If the route lookup is plausible for
    // this aircraft, join the origin airport to where the data starts with an ESTIMATED great
    // circle (dotted). Without a plausible route there is nothing to join to.
    const route = info?.route
    estimateDrawn = false
    const first = body[0] ?? extra[0]
    if (route && first && !routeMismatch(a, cur, route)) {
      if (distanceNm(route.origin, { lat: first[1], lon: first[0] }) > 8) {
        features.push(line('estimate', greatCircle(route.origin, { lat: first[1], lon: first[0] })))
        estimateDrawn = true
      }
    }
    src.setData({ type: 'FeatureCollection', features })
  }

  function clearPath() {
    map.getSource<GeoJSONSource>(PATH_SOURCE)?.setData(EMPTY)
    map.getSource<GeoJSONSource>(TRAIL_SOURCE)?.setData(EMPTY)
    trailKey = ''
    trailPts = []
  }

  // ---- drawing: only the visible side of the globe ----
  function visibleRadiusDeg(): number {
    const z = map.getZoom()
    if (z < 3) return 100 // whole near hemisphere plus a margin for the auto-rotation
    const el = map.getContainer()
    const halfDiagonalPx = Math.hypot(el.clientWidth, el.clientHeight) / 2
    const degPerPx = 360 / (512 * 2 ** z)
    return Math.min(100, Math.max(3, halfDiagonalPx * degPerPx * 1.5))
  }

  function draw() {
    const src = map.getSource<GeoJSONSource>(ID)
    if (!src) return
    const now = Date.now()
    const stale = feedStale()
    const c = map.getCenter()
    const cLat = c.lat * RAD
    const cLon = c.lng * RAD
    const cx = Math.cos(cLat) * Math.cos(cLon)
    const cy = Math.cos(cLat) * Math.sin(cLon)
    const cz = Math.sin(cLat)
    const minDot = Math.cos(visibleRadiusDeg() * RAD)
    const features: Feature[] = []
    for (const a of everything()) {
      if (now - a.reportedAt > KEEP_MS) continue
      const p = shown(a, now)
      const lat = p[1] * RAD
      const lon = p[0] * RAD
      const cl = Math.cos(lat)
      // dot product of the aircraft's and the view centre's position vectors: > 0 means the near side
      const facing = cl * Math.cos(lon) * cx + cl * Math.sin(lon) * cy + Math.sin(lat) * cz
      if (a.hex === selected) continue // drawn as a marker, see markerLoop
      if (facing < minDot) continue
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: p },
        properties: {
          hex: a.hex,
          track: a.track ?? 0,
          stale,
          selected: false,
          category: a.category,
          icon: ICONS[a.category],
        },
      })
    }
    shownCount = features.length
    src.setData({ type: 'FeatureCollection', features })

    const sel = find(selected)
    if (sel) updatePath(sel, now)
    // keep the hover tooltip attached to its moving aircraft
    const hovered = find(hoverHex)
    if (hovered && tip.isOpen()) tip.setLngLat(shown(hovered, now))
  }

  // A jet moves about 0.064 degrees per second. Zoomed out that is under a pixel per second, so
  // redraws are rare; zoomed in on a few aircraft they run ~30 times a second so icons glide
  // instead of jumping.
  function nextDrawDelay(): number {
    const zoom = map.getZoom()
    if (zoom >= SMOOTH_ZOOM && shownCount <= SMOOTH_MAX_AIRCRAFT) return SMOOTH_FRAME_MS
    const pxPerDegree = (512 * 2 ** zoom) / 360
    return Math.round(Math.min(5000, Math.max(500, (1.5 / (0.064 * pxPerDegree)) * 1000)))
  }

  function loop() {
    if (stopped) return
    if (!document.hidden && enabled) draw()
    drawTimer = window.setTimeout(loop, nextDrawDelay())
  }

  // ---- selection and details ----
  function resetDetails() {
    detailAbort?.abort()
    detailAbort = undefined
    info = undefined
    infoState = 'idle'
    infoError = undefined
    track = undefined
    commonsPhotos = []
    photosRequested = false
    trackTakeoff = false
    estimateDrawn = false
    trackLineKey = ''
    clearPath()
  }

  async function api<T>(path: string, signal: AbortSignal): Promise<T> {
    let res: Response
    try {
      res = await fetch(API + path, { signal })
    } catch (e) {
      if (isAbort(e)) throw e
      throw new RequestError('Backend unavailable')
    }
    const body = (await res.json().catch(() => null)) as ({ error?: ApiError } & T) | null
    if (!res.ok || !body) {
      throw new RequestError(body?.error?.message ?? `Flight service error (${res.status})`, body?.error?.retryAfter)
    }
    return body
  }

  /** A photo of the aircraft's type from Wikipedia, used when there is no photo of this airframe. */
  /** Photos from Wikimedia Commons: this exact aircraft (by registration), else one like it. */
  function requestPhotos() {
    const hex = selected
    const ac = info?.aircraft
    const signal = detailAbort?.signal
    if (!hex || !ac || !signal || photosRequested) return
    const reg = ac.registration ?? ''
    const type = ac.type ?? ac.icaoType ?? ''
    const airline = info?.route?.airline?.name ?? ac.owner ?? ''
    if (!reg && !(type && airline)) return
    photosRequested = true
    api<PhotosBody>(`/photos?reg=${encodeURIComponent(reg)}&type=${encodeURIComponent(type)}&airline=${encodeURIComponent(airline)}`, signal)
      .then((p) => {
        if (selected !== hex || !Array.isArray(p.photos)) return
        commonsPhotos = p.photos
        refreshUi()
      })
      .catch(() => undefined)
  }

  function loadDetails(hex: string) {
    resetDetails()
    const controller = new AbortController()
    detailAbort = controller
    const { signal } = controller
    const callsign = find(hex)?.callsign
    infoState = 'loading'

    api<RouteBody>(`/route/${hex}${callsign ? `?callsign=${encodeURIComponent(callsign)}` : ''}`, signal)
      .then((body) => {
        if (selected !== hex) return
        info = body
        infoState = 'done'
        const cur = find(hex)
        if (cur) updatePath(cur, Date.now())
        requestPhotos()
      })
      .catch((e: unknown) => {
        if (isAbort(e) || selected !== hex) return
        infoState = 'error'
        infoError = e instanceof Error ? e.message : 'Route lookup unavailable.'
      })
      .finally(() => selected === hex && refreshUi())

    api<TrackBody>(`/track/${hex}`, signal)
      .then((body) => {
        if (selected !== hex || !body.track || body.track.points.length < 2) return
        trackTakeoff = body.track.takeoff === true
        track = body.track.points.map(([lat, lon, t, alt]) => [lon, lat, t, alt ?? 0] as [number, number, number, number])
      })
      .catch(() => undefined) // without a track the line just starts from what this page has seen
      .finally(() => selected === hex && refreshUi())
  }

  function makeMarkerElement(category: AircraftCategory): HTMLElement {
    const el = document.createElement('div')
    el.style.cssText = 'width:38px;height:38px;border:1.5px solid #4cc9f0;border-radius:50%;pointer-events:none;display:grid;place-items:center;box-shadow:0 0 14px rgba(76,201,240,.45)'
    el.innerHTML = `<svg viewBox="0 0 64 64" width="26" height="26" aria-hidden="true"><path d="${AIRCRAFT_PATHS[category]}" fill="#e6f6ff" stroke="#07111c" stroke-width="2.5" paint-order="stroke"/></svg>`
    return el
  }

  function stopMarker() {
    cancelAnimationFrame(markerFrame)
    marker?.remove()
    marker = undefined
    markerCategory = undefined
  }

  function markerLoop() {
    const a = find(selected)
    if (stopped || !selected || !a || !enabled) {
      stopMarker()
      return
    }
    if (!marker || markerCategory !== a.category) {
      marker?.remove()
      markerCategory = a.category
      marker = new Marker({ element: makeMarkerElement(a.category), rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat(shown(a, Date.now()))
        .addTo(map)
    }
    marker.setLngLat(shown(a, Date.now())).setRotation(a.track ?? 0)
    markerFrame = requestAnimationFrame(markerLoop)
  }

  function select(hex: string | undefined) {
    if (hex && airportSel) selectAirport(undefined)
    selected = hex
    stopMarker()
    if (!hex) {
      extra = undefined
      resetDetails()
      immersive.close() // keeps wants3d, so the next aircraft opens in 3D again
    } else {
      const picked = find(hex)
      if (picked) {
        // A moderate close-up; the user can still pan/zoom freely after selection.
        map.flyTo({ center: shown(picked, Date.now()), zoom: Math.max(map.getZoom(), 5.5), duration: 1250, essential: true })
      }
      loadDetails(hex)
      markerFrame = requestAnimationFrame(markerLoop)
      if (wants3d) immersive.open()
    }
    refreshUi()
    draw()
  }

  function setEnabled(on: boolean) {
    enabled = on
    for (const id of layers) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
    if (!on) {
      tip.remove()
      select(undefined)
    } else if (canFetch() && Date.now() - dataAt > pollMs) {
      void fetchWorld()
    }
    refreshUi()
  }

  // ---- fetching ----
  const canFetch = () => enabled && !stopped && !busy && !document.hidden && Date.now() >= nextAllowedAt

  function backoff(retryAfter?: number) {
    fails++
    // Nothing loaded yet and the server may just be waking up (free hosting sleeps): try again soon, twice
    const wait = !dataAt && fails <= 2 && !retryAfter ? 8000 : Math.min(pollMs * 2 ** (fails - 1), MAX_BACKOFF_MS)
    nextAllowedAt = Date.now() + Math.max((retryAfter ?? 0) * 1000, wait)
  }

  function applyWorld(body: WorldBody & { rows: WorldRow[] }) {
    const now = Date.now()
    const snapshotAt = now - body.ageMs
    const previous = find(selected)
    const next = new Map<string, Tracked>()
    for (const r of body.rows) {
      const ageS = r[11]
      if (ageS > MAX_POSITION_AGE_S) continue
      const t: Tracked = {
        hex: r[0],
        lat: r[2],
        lon: r[3],
        alt: r[5] === 1 ? 'ground' : r[4],
        category: classifyAircraft(r[1]),
        reportedAt: snapshotAt - ageS * 1000,
        bx: 0,
        by: 0,
        bAt: 0,
      }
      if (r[1]) t.callsign = r[1]
      if (r[12]) t.country = r[12]
      if (r[6] !== null) t.gs = r[6]
      if (r[7] !== null) t.track = r[7]
      if (r[8] !== null) t.vr = r[8]
      if (r[9]) t.squawk = r[9]
      if (r[10]) t.src = r[10]
      const old = aircraft.get(t.hex)
      if (old && old.reportedAt >= t.reportedAt) {
        next.set(t.hex, old) // the same report again (cached data): keep what is already moving
        continue
      }
      if (old) {
        // glide from where the icon is now to where the fresh report puts it
        const [ox, oy] = shown(old, now)
        const [nx, ny] = dead(t, now)
        const bx = wrapLon(ox - nx)
        const by = oy - ny
        if (Math.abs(bx) < 3 && Math.abs(by) < 3) {
          t.bx = bx
          t.by = by
          t.bAt = now
        }
      }
      const h = history.get(t.hex) ?? []
      const last = h[h.length - 1]
      if (!last || Math.abs(last[0] - t.lon) + Math.abs(last[1] - t.lat) > 0.01) {
        h.push([t.lon, t.lat, Math.floor(t.reportedAt / 1000), t.alt === 'ground' ? 0 : (t.alt ?? 0)])
        if (h.length > 1500) h.splice(0, h.length - 1500)
      }
      history.set(t.hex, h)
      next.set(t.hex, t)
    }
    for (const hex of history.keys()) if (!next.has(hex) && hex !== selected) history.delete(hex)
    aircraft = next
    extra = selected && !next.has(selected) ? previous : undefined
    dataAt = snapshotAt
    updateBusy()
  }

  async function fetchWorld() {
    busy = true
    lastAttemptAt = Date.now()
    refreshUi()
    try {
      const c = map.getCenter()
      regionWide = map.getZoom() < WIDE_BELOW_ZOOM
      const body = await api<WorldBody>(`/world?lat=${c.lat.toFixed(1)}&lon=${c.lng.toFixed(1)}${regionWide ? '&wide=1' : ''}`, abort.signal)
      if (!Array.isArray(body.rows)) throw new RequestError('Invalid flight data')
      applyWorld(body as WorldBody & { rows: WorldRow[] })
      regionCenter = body.center
      if (body.provider === 'adsb.lol' || body.provider === 'adsb.fi') provider = body.provider
      if (body.error) {
        lastError = body.error.message
        backoff(body.error.retryAfter)
      } else {
        lastError = null
        fails = 0
      }
    } catch (e) {
      if (isAbort(e)) return
      lastError = e instanceof Error ? e.message : 'Flight data unavailable'
      backoff(e instanceof RequestError ? e.retryAfter : undefined)
    } finally {
      busy = false
      if (!stopped) {
        refreshUi()
        draw()
      }
    }
  }

  async function loadStatus() {
    try {
      const res = await fetch(`${API}/status`, { signal: abort.signal })
      const s = (await res.json()) as { pollMs?: number }
      if (typeof s.pollMs === 'number' && s.pollMs >= 10_000) pollMs = s.pollMs
    } catch {
      // the first real request reports the problem
    }
  }

  // ---- search (callsign or ICAO hex, within the latest snapshot) ----
  function search(raw: string) {
    const q = raw.trim().toUpperCase()
    if (q.length < 2) return
    const all = everything()
    const openAirport = (a: Airport) => {
      hud.setSearchMessage(null)
      selectAirport(a, true)
    }
    // 1. an exact flight, 2. an exact airport code, 3. flights starting with it, 4. airports by name
    let hit = all.find((a) => a.hex.toUpperCase() === q || a.callsign?.toUpperCase() === q)
    const matches = airports.search(q)
    const exactAirport = matches.find((a) => a.iata === q || a.icao === q)
    if (!hit && exactAirport) return openAirport(exactAirport)
    if (!hit) {
      const prefix = all.filter((a) => a.callsign?.toUpperCase().startsWith(q))
      if (prefix.length === 1) hit = prefix[0]
      else if (prefix.length > 1 && !matches.length) return hud.setSearchMessage(`${prefix.length} callsigns start with ${q}. Type more of it`)
    }
    if (!hit && matches.length === 1) return openAirport(matches[0])
    if (!hit && matches.length > 1) {
      return hud.setSearchMessage(`${matches.length}+ airports match: ${matches.slice(0, 3).map((a) => a.iata || a.icao).join(', ')}. Type its code`)
    }
    if (!hit) return hud.setSearchMessage('No flight or airport found. A flight may be off radar or outside coverage')
    hud.setSearchMessage(null)
    select(hit.hex)
  }

  // ---- interaction ----
  const hitAt = (p: { x: number; y: number }) => {
    const box: [[number, number], [number, number]] = [
      [p.x - 10, p.y - 10],
      [p.x + 10, p.y + 10],
    ]
    // The style can be rebuilding (or a layer can fail to initialize).
    // Avoid querying a missing layer during that window.
    if (!map.getLayer(ID)) return undefined
    return map.queryRenderedFeatures(box, { layers: [ID] })[0]?.properties?.hex as string | undefined
  }

  const onClick = (e: { point: { x: number; y: number } }) => {
    const hex = hitAt(e.point)
    if (hex) return select(hex)
    const ap = airports.hit(e.point)
    if (ap) {
      select(undefined)
      return selectAirport(ap, map.getZoom() < 8)
    }
    select(undefined)
    selectAirport(undefined)
  }

  const onMouseMove = (e: { point: { x: number; y: number } }) => {
    const t = performance.now()
    if (t - lastHover < 50) return
    lastHover = t
    hoverHex = hitAt(e.point)
    const a = find(hoverHex)
    map.getCanvas().style.cursor = a ? 'pointer' : ''
    if (!a) return void tip.remove()
    const box = document.createElement('div')
    box.textContent = [
      label(a),
      [a.alt === 'ground' ? 'on ground' : a.alt === null ? undefined : `${a.alt.toLocaleString()} ft`, a.gs === undefined ? undefined : `${Math.round(a.gs)} kt`]
        .filter(Boolean)
        .join(' · '),
    ]
      .filter(Boolean)
      .join('\n')
    tip.setLngLat(shown(a, Date.now())).setDOMContent(box).addTo(map)
  }

  // The backup only covers an area: load a new one when the map has moved away from it
  function refreshRegion() {
    if (!regionCenter || !canFetch() || Date.now() - lastAttemptAt < 20_000) return
    const c = map.getCenter()
    const wide = map.getZoom() < WIDE_BELOW_ZOOM
    if (wide !== regionWide || distanceNm({ lat: c.lat, lon: c.lng }, regionCenter) > (wide ? 350 : 90)) void fetchWorld()
  }

  // Redraw shortly after the view settles so the newly visible side fills in
  const onMoveEnd = () => {
    window.clearTimeout(moveTimer)
    moveTimer = window.setTimeout(() => {
      if (!enabled) return
      draw()
      refreshRegion()
    }, 200)
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (immersive.isOpen) return closeImmersive()
      if (selected) select(undefined)
      if (airportSel) selectAirport(undefined)
    }
  }
  const onVisible = () => {
    if (!document.hidden && canFetch() && Date.now() - dataAt > pollMs) void fetchWorld()
  }

  map.on('click', onClick)
  map.on('mousemove', onMouseMove)
  map.on('moveend', onMoveEnd)
  window.addEventListener('keydown', onKey)
  document.addEventListener('visibilitychange', onVisible)

  // Poll on schedule and keep the ages in the HUD current
  const clockTimer = window.setInterval(() => {
    if (canFetch() && Date.now() - lastAttemptAt >= pollMs) void fetchWorld()
    else refreshRegion()
    if (airportSel) updateBoardRoutes()
    refreshUi()
  }, 1000)

  void loadStatus().then(() => {
    if (!stopped && canFetch()) void fetchWorld()
    refreshUi()
  })
  refreshUi()
  loop()

  return () => {
    stopped = true
    abort.abort()
    detailAbort?.abort()
    window.clearTimeout(drawTimer)
    stopMarker()
    airports.destroy()
    window.clearTimeout(moveTimer)
    window.clearInterval(clockTimer)
    window.removeEventListener('keydown', onKey)
    document.removeEventListener('visibilitychange', onVisible)
    tip.remove()
    airportAbort?.abort()
    immersive.destroy()
    airportPanel.destroy()
    detail.destroy()
    hud.destroy()
    // The map may already have been destroyed by React cleanup
    if (map.style) {
      map.off('click', onClick)
      map.off('mousemove', onMouseMove)
      map.off('moveend', onMoveEnd)
      for (const id of [RING_ID, ID, HEAD_LAYER, FLOWN_LAYER, ESTIMATE_LAYER]) if (map.getLayer(id)) map.removeLayer(id)
      for (const id of [ID, PATH_SOURCE, TRAIL_SOURCE]) if (map.getSource(id)) map.removeSource(id)
    }
  }
}
