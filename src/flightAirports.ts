// Airport layer for ATLAS: an icon for every airport in the bundled OurAirports data
// (public domain, /airports.json), names shown only when zoomed in, plus runway lookup so a
// takeoff can be drawn along the runway.
import type { Feature, FeatureCollection, Point } from 'geojson'
import { Marker, type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl'
import { RAD, bearingDeg, distanceNm } from './flightGeo'

type AirportRow = [icao: string, iata: string, name: string, lat: number, lon: number, rank: number]

export interface Airport {
  icao: string
  iata: string
  name: string
  lat: number
  lon: number
  rank: number // 0 large, 1 medium, 2 small
}

interface AirportFile {
  airports: AirportRow[]
  runways: Record<string, Array<[number, number, number, number]>> // [lat1, lon1, lat2, lon2]
}

const SOURCE = 'atlas-airports'
const ICON = 'atlas-airport'
const LAYERS = [
  { id: 'atlas-airports-0', rank: 0, minzoom: 2.6 },
  { id: 'atlas-airports-1', rank: 1, minzoom: 5 },
  { id: 'atlas-airports-2', rank: 2, minzoom: 7 },
]
const LABEL_MIN_ZOOM = [6, 7, 8.5] // names appear from this zoom, per airport rank
const MAX_LABELS = 70

let filePromise: Promise<AirportFile | null> | undefined
function loadFile(): Promise<AirportFile | null> {
  filePromise ??= fetch('/airports.json')
    .then((r) => (r.ok ? (r.json() as Promise<AirportFile>) : null))
    .catch(() => null)
  return filePromise
}

/** Round airport badge with crossed runways. White on transparent so it can be tinted (SDF). */
function airportIcon(): ImageData {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const c = canvas.getContext('2d')!
  c.strokeStyle = '#fff'
  c.lineCap = 'round'
  c.lineWidth = 4
  c.beginPath()
  c.arc(24, 24, 17, 0, Math.PI * 2)
  c.stroke()
  c.lineWidth = 4.5
  c.beginPath()
  c.moveTo(15, 33)
  c.lineTo(33, 15)
  c.moveTo(15, 15)
  c.lineTo(33, 33)
  c.stroke()
  return c.getImageData(0, 0, size, size)
}

export interface AirportLayer {
  /** Nearest airport within maxNm of the point, if any. */
  nearest(lat: number, lon: number, maxNm: number): Airport | undefined
  /** The takeoff drawn along a runway, or undefined when no runway fits. */
  takeoffOnRunway(points: Array<[number, number]>): Array<[number, number]> | undefined
  destroy(): void
}

export function mountAirports(map: MapLibreMap): AirportLayer {
  let airports: Airport[] = []
  let runways: AirportFile['runways'] = {}
  let stopped = false
  const labels = new Map<string, Marker>()

  map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  if (!map.hasImage(ICON)) map.addImage(ICON, airportIcon(), { pixelRatio: 2, sdf: true })
  for (const l of LAYERS) {
    map.addLayer({
      id: l.id,
      type: 'symbol',
      source: SOURCE,
      minzoom: l.minzoom,
      filter: ['==', ['get', 'rank'], l.rank],
      layout: {
        'icon-image': ICON,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.3, 6, 0.4, 10, 0.55],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-rotation-alignment': 'viewport',
      },
      paint: { 'icon-color': '#9fb4c4', 'icon-opacity': 0.8 },
    })
  }

  function refreshLabels() {
    if (stopped) return
    const z = map.getZoom()
    const want = new Map<string, Airport>()
    if (z >= LABEL_MIN_ZOOM[0]) {
      const c = map.getCenter()
      const el = map.getContainer()
      const halfDiag = Math.hypot(el.clientWidth, el.clientHeight) / 2
      const radiusDeg = Math.min(100, (halfDiag * 360) / (512 * 2 ** z) * 1.05)
      const minDot = Math.cos(radiusDeg * RAD)
      const cl = Math.cos(c.lat * RAD)
      const cx = cl * Math.cos(c.lng * RAD)
      const cy = cl * Math.sin(c.lng * RAD)
      const cz = Math.sin(c.lat * RAD)
      for (const a of airports) {
        if (z < LABEL_MIN_ZOOM[a.rank]) continue
        const al = Math.cos(a.lat * RAD)
        if (al * Math.cos(a.lon * RAD) * cx + al * Math.sin(a.lon * RAD) * cy + Math.sin(a.lat * RAD) * cz < minDot) continue
        want.set(a.icao, a)
        if (want.size >= MAX_LABELS) break // airports are sorted large first
      }
    }
    for (const [id, m] of labels) {
      if (!want.has(id)) {
        m.remove()
        labels.delete(id)
      }
    }
    for (const [id, a] of want) {
      if (labels.has(id)) continue
      const e = document.createElement('div')
      e.textContent = a.name.replace(/ (International|Intl\.?) /i, ' ').replace(/ Airport$/i, '')
      e.style.cssText =
        'pointer-events:none;white-space:nowrap;font:500 10px Inter,system-ui,sans-serif;color:#cfe0ec;text-shadow:0 0 3px #04101c,0 0 3px #04101c,0 0 6px #04101c'
      labels.set(id, new Marker({ element: e, anchor: 'left', offset: [9, 0] }).setLngLat([a.lon, a.lat]).addTo(map))
    }
  }

  let timer: number | undefined
  const onMove = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(refreshLabels, 150)
  }
  map.on('moveend', onMove)

  void loadFile().then((file) => {
    if (!file || stopped) return
    airports = file.airports.map(([icao, iata, name, lat, lon, rank]) => ({ icao, iata, name, lat, lon, rank }))
    airports.sort((a, b) => a.rank - b.rank)
    runways = file.runways
    const features: Array<Feature<Point>> = airports.map((a) => ({
      type: 'Feature',
      properties: { rank: a.rank },
      geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
    }))
    const data: FeatureCollection<Point> = { type: 'FeatureCollection', features }
    map.getSource<GeoJSONSource>(SOURCE)?.setData(data)
    refreshLabels()
  })

  function nearest(lat: number, lon: number, maxNm: number): Airport | undefined {
    let best: Airport | undefined
    let bestD = maxNm
    const here = { lat, lon }
    for (const a of airports) {
      if (Math.abs(a.lat - lat) > 1 || Math.abs(a.lon - lon) > 2) continue // cheap pre-filter
      const d = distanceNm(here, a)
      if (d <= bestD) {
        best = a
        bestD = d
      }
    }
    return best
  }

  function takeoffOnRunway(points: Array<[number, number]>): Array<[number, number]> | undefined {
    if (points.length < 2) return undefined
    const p0 = { lat: points[0][1], lon: points[0][0] }
    const ap = nearest(p0.lat, p0.lon, 5)
    const rws = ap && runways[ap.icao]
    if (!ap || !rws?.length) return undefined
    // direction of the climb-out: towards the first point that is clearly away from the start
    let j = 1
    while (j < points.length - 1 && distanceNm(p0, { lat: points[j][1], lon: points[j][0] }) < 2) j++
    const heading = bearingDeg(p0, { lat: points[j][1], lon: points[j][0] })
    let best: { from: [number, number]; to: [number, number]; diff: number } | undefined
    for (const [la1, lo1, la2, lo2] of rws) {
      for (const [from, to] of [
        [[lo1, la1], [lo2, la2]],
        [[lo2, la2], [lo1, la1]],
      ] as Array<[[number, number], [number, number]]>) {
        const rh = bearingDeg({ lat: from[1], lon: from[0] }, { lat: to[1], lon: to[0] })
        const diff = Math.abs(((rh - heading + 540) % 360) - 180)
        if (!best || diff < best.diff) best = { from, to, diff }
      }
    }
    if (!best || best.diff > 60) return undefined
    // keep only the points that are beyond the runway's far end
    let k = 1
    while (k < points.length && distanceNm({ lat: best.to[1], lon: best.to[0] }, { lat: points[k][1], lon: points[k][0] }) < 2.5) k++
    return [best.from, best.to, ...points.slice(k)]
  }

  return {
    nearest,
    takeoffOnRunway,
    destroy() {
      stopped = true
      window.clearTimeout(timer)
      map.off('moveend', onMove)
      for (const m of labels.values()) m.remove()
      labels.clear()
      if (map.style) {
        for (const l of LAYERS) if (map.getLayer(l.id)) map.removeLayer(l.id)
        if (map.getSource(SOURCE)) map.removeSource(SOURCE)
      }
    },
  }
}
