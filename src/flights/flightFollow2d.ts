// 2D mode: locks the flat map on the selected flight and draws its path.
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'
import { splitAtAntimeridian } from './flightGeo'
import type { SkyFrame } from './flightSky'

const ID = 'atlas-path-2d'
const GLOW_ID = 'atlas-path-2d-glow'
const ZOOM = 8.5

const STOPS: Array<[number, [number, number, number]]> = [
  [0, [255, 106, 31]],
  [10000, [255, 230, 0]],
  [20000, [53, 240, 106]],
  [30000, [22, 217, 255]],
  [40000, [196, 92, 255]],
]

function altHex(ft: number): string {
  const clamped = Math.max(0, Math.min(40000, ft))
  let i = STOPS.findIndex(([f]) => clamped <= f)
  if (i <= 0) {
    const [r, g, b] = STOPS[0][1]
    return `rgb(${r},${g},${b})`
  }
  const [f0, a] = STOPS[i - 1]
  const [f1, b] = STOPS[i]
  const k = (clamped - f0) / (f1 - f0)
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * k)},${Math.round(a[1] + (b[1] - a[1]) * k)},${Math.round(a[2] + (b[2] - a[2]) * k)})`
}

export function createFollow2d(map: MapLibreMap, getFrame: () => SkyFrame | null) {
  let raf = 0
  let active = false
  let drawn = ''
  let drag: number | undefined
  let dragged = 0
  map.addSource(ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  map.addLayer({
    id: GLOW_ID,
    type: 'line',
    source: ID,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': 7.5, 'line-opacity': 0.28, 'line-blur': 3 },
  })
  map.addLayer({
    id: ID,
    type: 'line',
    source: ID,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': 2.6, 'line-opacity': 0.96 },
  })

  function path(f: SkyFrame | null) {
    const key = f ? `${f.trailKey}:${f.lon.toFixed(4)}:${f.lat.toFixed(4)}` : ''
    if (key === drawn) return
    drawn = key
    const points: SkyFrame['trail'] = f ? [...f.trail, [f.lon, f.lat, f.altFt]] : []
    const features = points.slice(1).flatMap((b, i) => {
      const a = points[i]
      const colour = altHex((a[2] + b[2]) / 2)
      return splitAtAntimeridian([[a[0], a[1]], [b[0], b[1]]]).map((coordinates) => ({
        type: 'Feature' as const,
        properties: { colour },
        geometry: { type: 'LineString' as const, coordinates },
      }))
    })
    map.getSource<GeoJSONSource>(ID)?.setData({ type: 'FeatureCollection', features })
  }

  function gestures(on: boolean) {
    for (const h of [map.dragPan, map.dragRotate, map.scrollZoom, map.boxZoom, map.doubleClickZoom, map.touchZoomRotate, map.touchPitch, map.keyboard]) {
      if (on) h.enable()
      else h.disable()
    }
    box.style.touchAction = on ? '' : 'none'
  }

  const box = map.getCanvasContainer()
  const down = (e: PointerEvent) => {
    dragged = 0
    drag = e.clientX
  }
  let turn = 0
  const move = (e: PointerEvent) => {
    if (!active || drag === undefined) return
    turn += (e.clientX - drag) * 0.3
    dragged += Math.abs(e.clientX - drag)
    drag = e.clientX
  }
  const up = () => (drag = undefined)
  box.addEventListener('pointerdown', down)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)

  function stop() {
    if (!active) return
    active = false
    cancelAnimationFrame(raf)
    gestures(true)
    if (map.style) path(null)
  }

  return {
    start() {
      stop()
      const f = getFrame()
      if (!f) return
      active = true
      map.stop()
      gestures(false)
      const began = performance.now()
      const from = map.getCenter()
      const zoom = map.getZoom()
      const pitch = map.getPitch()
      const bearing = map.getBearing()
      turn = 0
      const step = () => {
        if (!active) return
        raf = requestAnimationFrame(step)
        const now = getFrame()
        if (!now) return
        const t = Math.min(1, (performance.now() - began) / 1600)
        const e = t * t * (3 - 2 * t)
        const z = zoom + (ZOOM - zoom) * e
        const off = (1 - e) * Math.min(1, 2 ** (zoom - z))
        const dLon = ((((from.lng - now.lon) % 360) + 540) % 360) - 180
        const mobile = map.getContainer().clientWidth <= 600
        map.jumpTo({
          center: [now.lon + dLon * off, now.lat + (from.lat - now.lat) * off],
          zoom: z,
          pitch: pitch * (1 - e),
          bearing: bearing + turn,
          padding: { top: 0, left: 0, right: mobile ? 0 : 356, bottom: mobile ? map.getContainer().clientHeight * 0.45 : 0 },
        })
        path(now)
      }
      step()
    },
    stop,
    consumeDrag() {
      const was = active && dragged > 5
      dragged = 0
      return was
    },
    get isActive() {
      return active
    },
    destroy() {
      stop()
      box.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (map.style && map.getLayer(ID)) map.removeLayer(ID)
      if (map.style && map.getLayer(GLOW_ID)) map.removeLayer(GLOW_ID)
      if (map.style && map.getSource(ID)) map.removeSource(ID)
    },
  }
}
