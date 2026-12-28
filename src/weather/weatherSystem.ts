// Live global weather & forecast system for ATLAS.
// Sources (100% free, no API key required):
//   - Open-Meteo batch API: real global wind vectors, cloud cover, precipitation & 5-day forecast (works everywhere, including oceans).
//   - RainViewer public API: live precipitation radar tiles (past 2h, Universal Blue, max zoom 7).
import type { Map as MapLibreMap, RasterSourceSpecification, RasterTileSource } from 'maplibre-gl'

export interface WeatherSystem {
  setEnabled(on: boolean): void
  /** Show the radar as it was at this time (ms); null returns to live. */
  setTime(ms: number | null): void
  readonly isEnabled: boolean
  destroy(): void
}

interface RainViewerFrame {
  time: number
  path: string
}

interface RainViewerData {
  host: string
  radar?: {
    past?: RainViewerFrame[]
  }
}

interface OpenMeteoCurrent {
  temperature_2m?: number
  apparent_temperature?: number
  relative_humidity_2m?: number
  precipitation?: number
  weather_code?: number
  cloud_cover?: number
  pressure_msl?: number
  wind_speed_10m?: number
  wind_direction_10m?: number
  wind_gusts_10m?: number
}

interface OpenMeteoData {
  utc_offset_seconds?: number
  current?: OpenMeteoCurrent
  hourly?: {
    time?: string[]
    temperature_2m?: number[]
    precipitation_probability?: number[]
    wind_speed_10m?: number[]
    weather_code?: number[]
  }
  daily?: {
    time?: string[]
    weather_code?: number[]
    temperature_2m_max?: number[]
    temperature_2m_min?: number[]
    precipitation_probability_max?: number[]
  }
}

interface GridPoint {
  lat: number
  lon: number
  u: number // east-west wind (m/s)
  v: number // north-south wind (m/s)
  speed: number // km/h
  cloud: number // 0..100
  precip: number // mm
  temp: number // C
}

interface Particle {
  lon: number
  lat: number
  age: number
  maxAge: number
}

const RADAR_SRC = 'atlas-wx-radar-src'
const RADAR_LAYER = 'atlas-wx-radar'
const REFRESH_MS = 5 * 60_000
const PLAY_INTERVAL_MS = 750
const PARTICLE_COUNT = window.matchMedia('(pointer: coarse)').matches ? 160 : 320

const WMO: Record<number, { label: string; icon: string }> = {
  0: { label: 'Clear', icon: '☀️' },
  1: { label: 'Mostly Clear', icon: '🌤️' },
  2: { label: 'Partly Cloudy', icon: '⛅' },
  3: { label: 'Overcast', icon: '☁️' },
  45: { label: 'Fog', icon: '🌫️' },
  48: { label: 'Rime Fog', icon: '🌫️' },
  51: { label: 'Light Drizzle', icon: '🌦️' },
  53: { label: 'Drizzle', icon: '🌦️' },
  55: { label: 'Dense Drizzle', icon: '🌧️' },
  61: { label: 'Light Rain', icon: '🌧️' },
  63: { label: 'Rain', icon: '🌧️' },
  65: { label: 'Heavy Rain', icon: '⛈️' },
  71: { label: 'Light Snow', icon: '🌨️' },
  73: { label: 'Snow', icon: '❄️' },
  75: { label: 'Heavy Snow', icon: '❄️' },
  80: { label: 'Rain Showers', icon: '🌦️' },
  81: { label: 'Showers', icon: '🌧️' },
  82: { label: 'Heavy Showers', icon: '⛈️' },
  95: { label: 'Thunderstorm', icon: '⛈️' },
  96: { label: 'T-Storm + Hail', icon: '⛈️' },
  99: { label: 'Severe T-Storm', icon: '⛈️' },
}

const wmoOf = (code?: number) => (code !== undefined && WMO[code] ? WMO[code] : { label: 'Variable', icon: '🌤️' })
const compass = (deg?: number) => {
  if (deg === undefined || !Number.isFinite(deg)) return ''
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]
}
const fmtTime = (unixS: number) => {
  const diffMin = Math.round((unixS * 1000 - Date.now()) / 60_000)
  if (Math.abs(diffMin) <= 6) return 'LIVE'
  const h = Math.floor(Math.abs(diffMin) / 60)
  const m = Math.abs(diffMin) % 60
  return h ? `-${h}h ${m}m` : `-${m}m`
}
const dayName = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: 'short' })
const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180

const CSS = `
.awx-canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2}
.awx-canvas[hidden]{display:none!important}
.awx-dock{position:absolute;bottom:20px;left:50%;transform:translateX(-50%);z-index:6;
  display:flex;flex-direction:column;align-items:center;gap:8px;max-width:calc(100vw - 32px);
  font:11.5px/1.35 "Inter",system-ui,-apple-system,sans-serif;color:#e2e8f0}
.awx-dock[hidden]{display:none!important}
.awx-bar{display:flex;align-items:center;gap:5px;padding:5px 8px;border-radius:99px;
  background:rgba(8,12,20,.76);backdrop-filter:blur(22px) saturate(150%);-webkit-backdrop-filter:blur(22px) saturate(150%);
  border:1px solid rgba(255,255,255,.09);box-shadow:0 10px 32px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.04);
  white-space:nowrap}
.awx-btn{border:0;border-radius:99px;padding:5px 10px;background:transparent;color:#94a3b8;
  font:600 10.5px/1 "Inter",system-ui,sans-serif;letter-spacing:.05em;cursor:pointer;transition:background .15s,color .15s}
.awx-btn:hover{color:#e2e8f0}
.awx-btn.on{background:rgba(56,189,248,.18);color:#e0f2fe}
.awx-play{width:26px;height:26px;padding:0;display:grid;place-items:center;border-radius:50%;
  background:rgba(255,255,255,.06);color:#e2e8f0;font-size:10px}
.awx-play:hover{background:rgba(56,189,248,.22);color:#fff}
.awx-sep{width:1px;height:14px;background:rgba(255,255,255,.1);margin:0 2px}
.awx-scrub{width:96px;accent-color:#38bdf8;height:3px;cursor:pointer}
.awx-time{font:600 10px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.04em;color:#7dd3fc;min-width:52px;text-align:center}
.awx-livebtn{border:0;border-radius:99px;padding:5px 10px;background:rgba(255,255,255,.05);color:#cbd5e1;
  font:500 10.5px/1 "JetBrains Mono",ui-monospace,monospace;cursor:pointer;display:flex;align-items:center;gap:6px;transition:background .15s}
.awx-livebtn:hover{background:rgba(255,255,255,.1)}
.awx-card{width:min(324px,calc(100vw - 32px));padding:14px 16px;border-radius:18px;
  background:rgba(8,12,20,.84);backdrop-filter:blur(26px) saturate(160%);-webkit-backdrop-filter:blur(26px) saturate(160%);
  border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 50px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.04);
  animation:awx-in .2s cubic-bezier(.22,1,.36,1)}
.awx-card[hidden]{display:none!important}
@keyframes awx-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.awx-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.awx-temp{font:600 28px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:-.02em;color:#f8fafc}
.awx-cond{font-size:12px;color:#94a3b8;margin-top:3px}
.awx-coords{font:500 9.5px/1 "JetBrains Mono",ui-monospace,monospace;color:#64748b;margin-top:4px}
.awx-metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid rgba(255,255,255,.07)}
.awx-m span{display:block;font-size:9px;letter-spacing:.12em;text-transform:uppercase;color:#64748b}
.awx-m b{display:block;margin-top:2px;font:600 12px "JetBrains Mono",ui-monospace,monospace;color:#e2e8f0;font-variant-numeric:tabular-nums}
.awx-sec{margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,.07)}
.awx-st{font-size:9px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#64748b;margin-bottom:7px}
.awx-hours{display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;padding-bottom:2px}
.awx-hours::-webkit-scrollbar{display:none}
.awx-hr{flex:none;min-width:44px;padding:6px 4px;border-radius:10px;background:rgba(255,255,255,.03);text-align:center}
.awx-hr small{display:block;font:500 9px "JetBrains Mono",ui-monospace,monospace;color:#64748b}
.awx-hr div{font-size:14px;margin:3px 0}
.awx-hr b{display:block;font:600 10.5px "JetBrains Mono",ui-monospace,monospace;color:#e2e8f0}
.awx-hr em{display:block;font:500 9px "JetBrains Mono",ui-monospace,monospace;font-style:normal;color:#38bdf8;margin-top:1px}
.awx-days{display:flex;flex-direction:column;gap:4px}
.awx-day{display:grid;grid-template-columns:42px 24px 1fr auto;align-items:center;gap:8px;font-size:11px;color:#cbd5e1}
.awx-day small{font:500 10px "JetBrains Mono",ui-monospace,monospace;color:#38bdf8}
.awx-day b{font:600 11px "JetBrains Mono",ui-monospace,monospace;color:#f1f5f9;font-variant-numeric:tabular-nums}
.awx-day span{color:#64748b}
.awx-foot{margin-top:10px;font-size:9px;color:#475569}
@media(max-width:640px){
  .awx-dock{top:max(62px,calc(env(safe-area-inset-top) + 52px));bottom:auto;left:50%;transform:translateX(-50%);max-width:calc(100vw - 16px)}
  .awx-bar{gap:3px;padding:4px 6px}
  .awx-scrub{width:56px}
  .awx-btn{padding:5px 7px;font-size:9.5px}
}
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export function createWeatherSystem(map: MapLibreMap): WeatherSystem {
  const style = el('style')
  style.textContent = CSS
  document.head.append(style)

  let enabled = false
  let destroyed = false
  let showWind = true
  let showClouds = true
  let showRadar = true
  let playing = false
  let playTimer: number | undefined
  let refreshTimer: number | undefined
  let moveTimer: number | undefined
  let raf = 0
  let host = 'https://tilecache.rainviewer.com'
  let radarFrames: RainViewerFrame[] = []
  let frameIdx = 0
  let nowIdx = 0
  let cardOpen = false
  let lastPointKey = ''
  let lastGridKey = ''
  let activeAbort: AbortController | undefined
  let gridAbort: AbortController | undefined
  let grid: GridPoint[] = []

  // Live animated weather canvas (wind streamlines + soft real cloud cover + precipitation cells)
  const canvas = el('canvas', 'awx-canvas')
  canvas.hidden = true
  const ctx = canvas.getContext('2d')!
  const particles: Particle[] = []

  // Minimal floating dock
  const dock = el('div', 'awx-dock')
  dock.hidden = true
  const card = el('div', 'awx-card')
  card.hidden = true
  const bar = el('div', 'awx-bar')
  const windBtn = el('button', 'awx-btn on', 'Wind')
  windBtn.type = 'button'
  const cloudBtn = el('button', 'awx-btn on', 'Clouds')
  cloudBtn.type = 'button'
  const radarBtn = el('button', 'awx-btn on', 'Radar')
  radarBtn.type = 'button'
  const sep1 = el('span', 'awx-sep')
  const playBtn = el('button', 'awx-btn awx-play', '▶')
  playBtn.type = 'button'
  playBtn.setAttribute('aria-label', 'Animate radar history')
  const scrub = el('input', 'awx-scrub')
  scrub.type = 'range'
  scrub.min = '0'
  scrub.max = '0'
  scrub.value = '0'
  const timeLbl = el('span', 'awx-time', 'LIVE')
  const sep2 = el('span', 'awx-sep')
  const liveBtn = el('button', 'awx-livebtn', 'Loading…')
  liveBtn.type = 'button'
  bar.append(windBtn, cloudBtn, radarBtn, sep1, playBtn, scrub, timeLbl, sep2, liveBtn)
  dock.append(card, bar)
  map.getContainer().append(canvas, dock)

  const styleReady = () => {
    try {
      return Boolean(map.getStyle())
    } catch {
      return false
    }
  }

  function resizeCanvas() {
    const elBox = map.getContainer()
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    canvas.width = Math.max(1, Math.floor(elBox.clientWidth * dpr))
    canvas.height = Math.max(1, Math.floor(elBox.clientHeight * dpr))
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  function removeRadar() {
    if (!styleReady()) return
    if (map.getLayer(RADAR_LAYER)) map.removeLayer(RADAR_LAYER)
    if (map.getSource(RADAR_SRC)) map.removeSource(RADAR_SRC)
  }

  function firstOverlayBefore(): string | undefined {
    for (const id of ['flights', 'atlas-airports-0', 'atlas-airports-busy', 'atlas-runways-line']) {
      if (map.getLayer(id)) return id
    }
    return undefined
  }

  function applyRadar() {
    if (!styleReady() || !enabled) return
    const rf = radarFrames[frameIdx]
    const url = showRadar && rf ? `${host}${rf.path}/256/{z}/{x}/{y}/2/1_1.png` : null
    if (!url) {
      removeRadar()
    } else {
      const existing = map.getSource(RADAR_SRC) as (RasterTileSource & { setTiles?: (t: string[]) => void }) | undefined
      if (existing && typeof existing.setTiles === 'function') {
        existing.setTiles([url])
      } else {
        removeRadar()
        const spec: RasterSourceSpecification = { type: 'raster', tiles: [url], tileSize: 256, maxzoom: 7 }
        map.addSource(RADAR_SRC, spec)
        map.addLayer(
          { id: RADAR_LAYER, type: 'raster', source: RADAR_SRC, paint: { 'raster-opacity': 0.72, 'raster-fade-duration': 200 } },
          firstOverlayBefore(),
        )
      }
    }
    if (rf) timeLbl.textContent = fmtTime(rf.time)
    else timeLbl.textContent = 'LIVE'
    scrub.max = String(Math.max(0, radarFrames.length - 1))
    scrub.value = String(frameIdx)
  }

  function sampleWind(lon: number, lat: number): { u: number; v: number; speed: number } | null {
    if (!grid.length) return null
    let su = 0
    let sv = 0
    let ss = 0
    let sw = 0
    for (const g of grid) {
      const dx = wrapLon(lon - g.lon)
      const dy = lat - g.lat
      const d2 = dx * dx + dy * dy + 8
      const w = 1 / d2
      su += g.u * w
      sv += g.v * w
      ss += g.speed * w
      sw += w
    }
    return sw > 0 ? { u: su / sw, v: sv / sw, speed: ss / sw } : null
  }

  function respawn(p: Particle) {
    const b = map.getBounds()
    const w = b.getEast() - b.getWest()
    const h = b.getNorth() - b.getSouth()
    const spanLon = Math.min(340, Math.max(2, w))
    const spanLat = Math.min(130, Math.max(2, h))
    const c = map.getCenter()
    p.lon = wrapLon(c.lng + (Math.random() - 0.5) * spanLon)
    p.lat = Math.max(-72, Math.min(72, c.lat + (Math.random() - 0.5) * spanLat))
    p.age = 0
    p.maxAge = 45 + Math.random() * 55
  }

  function initParticles() {
    particles.length = 0
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const p: Particle = { lon: 0, lat: 0, age: 0, maxAge: 80 }
      respawn(p)
      p.age = Math.random() * p.maxAge
      particles.push(p)
    }
  }

  function isVisibleSide(lon: number, lat: number): boolean {
    if (map.getProjection()?.type !== 'globe') return true
    const c = map.getCenter()
    const r = Math.PI / 180
    const cl = Math.cos(lat * r)
    const cc = Math.cos(c.lat * r)
    const dot =
      cl * Math.cos(lon * r) * cc * Math.cos(c.lng * r) +
      cl * Math.sin(lon * r) * cc * Math.sin(c.lng * r) +
      Math.sin(lat * r) * Math.sin(c.lat * r)
    return dot > 0.12
  }

  function drawOverlay() {
    if (!enabled || destroyed) return
    const w = map.getContainer().clientWidth
    const h = map.getContainer().clientHeight
    ctx.clearRect(0, 0, w, h)

    // the chase view draws its own 3D weather: ground-projected circles would float in its sky
    const chasing = Boolean(map.getLayer('atlas-hologram')) && !map.dragPan.isEnabled()
    dock.hidden = chasing
    if (map.getLayer(RADAR_LAYER)) {
      const opacity = chasing ? 0 : 0.72
      if (map.getPaintProperty(RADAR_LAYER, 'raster-opacity') !== opacity) map.setPaintProperty(RADAR_LAYER, 'raster-opacity', opacity)
    }
    if (chasing) {
      raf = requestAnimationFrame(drawOverlay)
      return
    }

    // 1. Live soft cloud-cover & precipitation glow cells from real Open-Meteo grid
    if (showClouds && grid.length) {
      const zoom = map.getZoom()
      const baseR = Math.max(36, Math.min(150, 26 * 2 ** (zoom * 0.35)))
      for (const g of grid) {
        if (g.cloud < 25 && g.precip < 0.1) continue
        if (!isVisibleSide(g.lon, g.lat)) continue
        const pt = map.project([g.lon, g.lat])
        if (pt.x < -baseR || pt.x > w + baseR || pt.y < -baseR || pt.y > h + baseR) continue

        if (g.cloud >= 25) {
          const alpha = Math.min(0.28, ((g.cloud - 20) / 80) * 0.28)
          const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, baseR)
          grad.addColorStop(0, `rgba(226, 238, 252, ${alpha.toFixed(3)})`)
          grad.addColorStop(0.55, `rgba(200, 220, 245, ${(alpha * 0.45).toFixed(3)})`)
          grad.addColorStop(1, 'rgba(200, 220, 245, 0)')
          ctx.fillStyle = grad
          ctx.beginPath()
          ctx.arc(pt.x, pt.y, baseR, 0, Math.PI * 2)
          ctx.fill()
        }

        if (g.precip >= 0.1) {
          const rRain = baseR * 0.65
          const aRain = Math.min(0.42, 0.16 + g.precip * 0.08)
          const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, rRain)
          grad.addColorStop(0, g.precip > 4 ? `rgba(192, 132, 252, ${aRain})` : `rgba(56, 189, 248, ${aRain})`)
          grad.addColorStop(0.6, `rgba(59, 130, 246, ${(aRain * 0.4).toFixed(3)})`)
          grad.addColorStop(1, 'rgba(59, 130, 246, 0)')
          ctx.fillStyle = grad
          ctx.beginPath()
          ctx.arc(pt.x, pt.y, rRain, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }

    // 2. Live animated wind streamlines
    if (showWind && grid.length) {
      const zoom = map.getZoom()
      const stepDeg = Math.max(0.015, Math.min(0.28, 0.32 / Math.max(1, zoom * 0.6)))
      ctx.lineWidth = 1.25
      ctx.lineCap = 'round'

      for (const p of particles) {
        if (p.age++ >= p.maxAge) respawn(p)
        const wind = sampleWind(p.lon, p.lat)
        if (!wind) continue
        if (!isVisibleSide(p.lon, p.lat)) {
          respawn(p)
          continue
        }
        const a = map.project([p.lon, p.lat])
        const nextLon = wrapLon(p.lon + wind.u * stepDeg)
        const nextLat = Math.max(-78, Math.min(78, p.lat + wind.v * stepDeg))
        const b = map.project([nextLon, nextLat])

        const dx = b.x - a.x
        const dy = b.y - a.y
        const segLen = Math.hypot(dx, dy)
        if (segLen > 0.4 && segLen < 60 && a.x > -20 && a.x < w + 20 && a.y > -20 && a.y < h + 20) {
          const life = Math.sin((p.age / p.maxAge) * Math.PI)
          const alpha = life * Math.min(0.75, 0.22 + wind.speed / 55)
          const color =
            wind.speed > 45
              ? `rgba(251, 191, 36, ${alpha.toFixed(3)})`
              : wind.speed > 25
                ? `rgba(56, 189, 248, ${alpha.toFixed(3)})`
                : `rgba(203, 213, 225, ${(alpha * 0.78).toFixed(3)})`
          ctx.strokeStyle = color
          ctx.beginPath()
          // Draw a short smooth streak along the wind vector
          ctx.moveTo(a.x - dx * 2.4, a.y - dy * 2.4)
          ctx.lineTo(b.x, b.y)
          ctx.stroke()
        }
        p.lon = nextLon
        p.lat = nextLat
      }
    }

    raf = requestAnimationFrame(drawOverlay)
  }

  async function loadRadar() {
    if (destroyed) return
    try {
      const res = await fetch('https://api.rainviewer.com/public/weather-maps.json')
      if (!res.ok) return
      const data = (await res.json()) as RainViewerData
      if (destroyed) return
      if (data.host) host = data.host
      const past = data.radar?.past ?? []
      radarFrames = past
      nowIdx = Math.max(0, past.length - 1)
      frameIdx = nowIdx
      if (enabled) applyRadar()
    } catch {
      if (enabled) applyRadar()
    }
  }

  async function loadWeatherGrid() {
    if (!enabled || destroyed) return
    const c = map.getCenter()
    const zoom = map.getZoom()
    const gridKey = `${Math.round(c.lat / 8)}:${Math.round(c.lng / 8)}:${Math.round(zoom)}`
    if (gridKey === lastGridKey && grid.length) return
    lastGridKey = gridKey

    const spanLat = Math.min(120, Math.max(12, 160 / 2 ** Math.max(0, zoom - 1.2)))
    const spanLon = Math.min(280, Math.max(16, 280 / 2 ** Math.max(0, zoom - 1.2)))
    const rows = 5
    const cols = 7
    const lats: string[] = []
    const lons: string[] = []
    for (let r = 0; r < rows; r++) {
      const lat = Math.max(-68, Math.min(68, c.lat + ((r / (rows - 1)) - 0.5) * spanLat))
      for (let k = 0; k < cols; k++) {
        const lon = wrapLon(c.lng + ((k / (cols - 1)) - 0.5) * spanLon)
        lats.push(lat.toFixed(2))
        lons.push(lon.toFixed(2))
      }
    }

    gridAbort?.abort()
    const ctrl = new AbortController()
    gridAbort = ctrl
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(',')}&longitude=${lons.join(',')}` +
        `&current=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m`
      const res = await fetch(url, { signal: ctrl.signal })
      if (!res.ok) {
        lastGridKey = ''
        return
      }
      const raw = (await res.json()) as Array<{ latitude?: number; longitude?: number; current?: OpenMeteoCurrent }> | { current?: OpenMeteoCurrent }
      const list = Array.isArray(raw) ? raw : [raw]
      const next: GridPoint[] = []
      list.forEach((item, idx) => {
        const cur = item.current
        if (!cur) return
        const spdKmh = cur.wind_speed_10m ?? 0
        const spdMs = spdKmh / 3.6
        // Meteorological wind direction is where wind blows FROM; negate to get blowing-TO vector
        const rad = (((cur.wind_direction_10m ?? 0) + 180) * Math.PI) / 180
        next.push({
          lat: Number(lats[idx]),
          lon: Number(lons[idx]),
          u: spdMs * Math.sin(rad),
          v: spdMs * Math.cos(rad),
          speed: spdKmh,
          cloud: cur.cloud_cover ?? 0,
          precip: cur.precipitation ?? 0,
          temp: cur.temperature_2m ?? 0,
        })
      })
      if (destroyed || !enabled || !next.length) return
      grid = next
      if (!particles.length) initParticles()
    } catch {
      if (!ctrl.signal.aborted) lastGridKey = '' // try again on the next move
    }
  }

  function renderForecast(lat: number, lon: number, data: OpenMeteoData) {
    const c = data.current
    const w = wmoOf(c?.weather_code)
    const head = el('div', 'awx-head')
    const left = el('div')
    left.append(
      el('div', 'awx-temp', c?.temperature_2m !== undefined ? `${Math.round(c.temperature_2m)}°C` : '—'),
      el('div', 'awx-cond', `${w.icon}  ${w.label}${c?.apparent_temperature !== undefined ? ` · feels ${Math.round(c.apparent_temperature)}°` : ''}`),
      el('div', 'awx-coords', `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}  ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`),
    )
    const closeBtn = el('button', 'awx-btn', '×')
    closeBtn.type = 'button'
    closeBtn.style.fontSize = '16px'
    closeBtn.onclick = () => {
      cardOpen = false
      card.hidden = true
    }
    head.append(left, closeBtn)

    const metrics = el('div', 'awx-metrics')
    const addM = (k: string, v: string) => {
      const m = el('div', 'awx-m')
      m.append(el('span', undefined, k), el('b', undefined, v))
      metrics.append(m)
    }
    const windKt = c?.wind_speed_10m !== undefined ? Math.round(c.wind_speed_10m * 0.539957) : undefined
    addM('Wind', windKt !== undefined ? `${windKt} kt ${compass(c?.wind_direction_10m)}` : '—')
    addM('Pressure', c?.pressure_msl !== undefined ? `${Math.round(c.pressure_msl)} hPa` : '—')
    addM('Humidity', c?.relative_humidity_2m !== undefined ? `${Math.round(c.relative_humidity_2m)}%` : '—')
    addM('Clouds', c?.cloud_cover !== undefined ? `${Math.round(c.cloud_cover)}%` : '—')
    addM('Gusts', c?.wind_gusts_10m !== undefined ? `${Math.round(c.wind_gusts_10m * 0.539957)} kt` : '—')
    addM('Rain', c?.precipitation !== undefined ? `${c.precipitation.toFixed(1)} mm` : '—')

    const hSec = el('div', 'awx-sec')
    hSec.append(el('div', 'awx-st', 'Next 12 hours'))
    const hours = el('div', 'awx-hours')
    const hTimes = data.hourly?.time ?? []
    const nowMs = Date.now() - 30 * 60_000
    let startIdx = hTimes.findIndex((t) => Date.parse(`${t}Z`) - (data.utc_offset_seconds ?? 0) * 1000 >= nowMs)
    if (startIdx < 0) startIdx = 0
    for (let i = startIdx; i < Math.min(hTimes.length, startIdx + 12); i++) {
      const cell = el('div', 'awx-hr')
      const dt = new Date(hTimes[i])
      const hr = `${String(dt.getHours()).padStart(2, '0')}:00`
      const hw = wmoOf(data.hourly?.weather_code?.[i])
      const temp = data.hourly?.temperature_2m?.[i]
      const pop = data.hourly?.precipitation_probability?.[i]
      cell.append(
        el('small', undefined, i === startIdx ? 'NOW' : hr),
        el('div', undefined, hw.icon),
        el('b', undefined, temp !== undefined ? `${Math.round(temp)}°` : '—'),
      )
      if (pop && pop >= 10) cell.append(el('em', undefined, `${pop}%`))
      hours.append(cell)
    }
    hSec.append(hours)

    const dSec = el('div', 'awx-sec')
    dSec.append(el('div', 'awx-st', '5-Day Forecast'))
    const days = el('div', 'awx-days')
    const dTimes = data.daily?.time ?? []
    for (let i = 0; i < Math.min(dTimes.length, 5); i++) {
      const row = el('div', 'awx-day')
      const dw = wmoOf(data.daily?.weather_code?.[i])
      const hi = data.daily?.temperature_2m_max?.[i]
      const lo = data.daily?.temperature_2m_min?.[i]
      const pop = data.daily?.precipitation_probability_max?.[i]
      row.append(
        el('div', undefined, i === 0 ? 'Today' : dayName(dTimes[i])),
        el('div', undefined, dw.icon),
        el('small', undefined, pop && pop >= 10 ? `${pop}% rain` : dw.label),
      )
      const temps = el('b')
      temps.append(document.createTextNode(hi !== undefined ? `${Math.round(hi)}° ` : '— '))
      temps.append(el('span', undefined, lo !== undefined ? `${Math.round(lo)}°` : ''))
      row.append(temps)
      days.append(row)
    }
    dSec.append(days)

    card.replaceChildren(head, metrics, hSec, dSec, el('div', 'awx-foot', 'Live wind, clouds & forecast: Open-Meteo · Radar: RainViewer'))
    liveBtn.textContent = c?.temperature_2m !== undefined ? `${w.icon} ${Math.round(c.temperature_2m)}°C` : 'Forecast'
  }

  async function fetchPointWeather(lat: number, lon: number) {
    const key = `${lat.toFixed(1)},${lon.toFixed(1)}`
    if (key === lastPointKey) return
    lastPointKey = key
    activeAbort?.abort()
    const ctrl = new AbortController()
    activeAbort = ctrl
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
        `&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
        `&hourly=temperature_2m,precipitation_probability,wind_speed_10m,weather_code` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
        `&forecast_days=5&timezone=auto`
      const res = await fetch(url, { signal: ctrl.signal })
      if (!res.ok) {
        lastPointKey = ''
        liveBtn.textContent = 'Forecast'
        return
      }
      const data = (await res.json()) as OpenMeteoData
      if (destroyed || !enabled) return
      renderForecast(lat, lon, data)
    } catch {
      if (!ctrl.signal.aborted) {
        lastPointKey = ''
        liveBtn.textContent = 'Forecast'
      }
    }
  }

  function stopPlay() {
    playing = false
    window.clearInterval(playTimer)
    playTimer = undefined
    playBtn.textContent = '▶'
  }

  function togglePlay() {
    if (playing) return stopPlay()
    if (radarFrames.length < 2) return
    playing = true
    playBtn.textContent = '❚❚'
    playTimer = window.setInterval(() => {
      if (!enabled || !radarFrames.length) return stopPlay()
      frameIdx = (frameIdx + 1) % radarFrames.length
      applyRadar()
    }, PLAY_INTERVAL_MS)
  }

  windBtn.onclick = () => {
    showWind = !showWind
    windBtn.classList.toggle('on', showWind)
  }
  cloudBtn.onclick = () => {
    showClouds = !showClouds
    cloudBtn.classList.toggle('on', showClouds)
  }
  radarBtn.onclick = () => {
    showRadar = !showRadar
    radarBtn.classList.toggle('on', showRadar)
    applyRadar()
  }
  playBtn.onclick = togglePlay
  scrub.oninput = () => {
    stopPlay()
    frameIdx = Math.max(0, Math.min(radarFrames.length - 1, Number(scrub.value)))
    applyRadar()
  }
  liveBtn.onclick = () => {
    cardOpen = !cardOpen
    card.hidden = !cardOpen
    if (cardOpen) {
      const c = map.getCenter()
      void fetchPointWeather(c.lat, c.lng)
    }
  }

  const onResize = () => resizeCanvas()
  const onMoveEnd = () => {
    if (!enabled) return
    window.clearTimeout(moveTimer)
    moveTimer = window.setTimeout(() => {
      const c = map.getCenter()
      void fetchPointWeather(c.lat, c.lng)
      void loadWeatherGrid()
    }, 500)
  }
  map.on('resize', onResize)
  map.on('moveend', onMoveEnd)

  return {
    get isEnabled() {
      return enabled
    },
    setTime(ms: number | null) {
      if (!enabled || !radarFrames.length) return
      stopPlay()
      let next = nowIdx
      if (ms !== null) radarFrames.forEach((f, i) => { if (Math.abs(f.time - ms / 1000) < Math.abs(radarFrames[next].time - ms / 1000)) next = i })
      if (next === frameIdx) return
      frameIdx = next
      applyRadar()
    },
    setEnabled(on: boolean) {
      if (on === enabled) return
      enabled = on
      dock.hidden = !on
      canvas.hidden = !on
      if (!on) {
        stopPlay()
        cancelAnimationFrame(raf)
        cardOpen = false
        card.hidden = true
        window.clearInterval(refreshTimer)
        refreshTimer = undefined
        removeRadar()
        return
      }
      resizeCanvas()
      initParticles()
      applyRadar()
      void loadRadar()
      void loadWeatherGrid()
      const c = map.getCenter()
      void fetchPointWeather(c.lat, c.lng)
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(drawOverlay)
      window.clearInterval(refreshTimer)
      refreshTimer = window.setInterval(() => {
        void loadRadar()
        lastGridKey = ''
        void loadWeatherGrid()
        lastPointKey = ''
        const centre = map.getCenter()
        void fetchPointWeather(centre.lat, centre.lng)
      }, REFRESH_MS)
    },
    destroy() {
      destroyed = true
      stopPlay()
      cancelAnimationFrame(raf)
      activeAbort?.abort()
      gridAbort?.abort()
      window.clearInterval(refreshTimer)
      window.clearTimeout(moveTimer)
      map.off('resize', onResize)
      map.off('moveend', onMoveEnd)
      removeRadar()
      canvas.remove()
      dock.remove()
      style.remove()
    },
  }
}
