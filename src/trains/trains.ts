// Live-style train layer for India: every train is placed from its timetable. The selected train also gets
// its reported delay and position when the server has a RailRadar key. Trains run on the track lines in tracks.json.
import type { FeatureCollection } from 'geojson'
import { Marker, Popup, type GeoJSONSource, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl'
import { cameraSection } from '../cameras'
import { createStationLayer } from './stations'
import { createTrainHologram, stockFor, type Stock } from './hologram'
import {
  activeRuns, clockText, dayText, istDay, joinHops, lengthKm, makeGeometry, makeLine, minuteAtKm, minuteOfRun, pointAt,
  reportedKm, runFor, runsOn, slice, stateAt, stateFromKm,
  type Line, type LngLat, type Report, type Run, type State, type TrainData,
} from './sim'

const SRC = 'trains'
const DOTS = 'trains-dots'
const ICONS = 'trains-icons'
const ROUTE = 'train-route'
const STOPS = 'train-stops'
const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }
const COLOURS: Record<Stock, string> = { vandebharat: '#e0f2fe', premium: '#fb7185', express: '#38bdf8', emu: '#34d399' }

/** 3D camera: bearing relative to the direction of travel. */
const VIEWS = { Chase: { turn: -32, pitch: 72, zoom: 17.4 }, Side: { turn: -90, pitch: 74, zoom: 17.2 }, Top: { turn: 0, pitch: 0, zoom: 16.8 } }

const CSS = `
.atr-tip .maplibregl-popup-content{background:rgba(8,12,20,.92);color:#e2e8f0;border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:6px 10px;font:600 12px "Inter",system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.4)}
.atr-tip .maplibregl-popup-tip{display:none}
.atr{position:absolute;font:12px/1.45 "Inter",system-ui,sans-serif;color:#e2e8f0;background:rgba(8,12,20,.76);backdrop-filter:blur(20px) saturate(150%);-webkit-backdrop-filter:blur(20px) saturate(150%);border:1px solid rgba(255,255,255,.09);box-shadow:0 8px 28px rgba(0,0,0,.38);z-index:7}
.atr[hidden]{display:none}
.atr button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
.atr-search{left:22px;top:64px;width:min(280px,calc(100vw - 100px));border-radius:14px}
.atr-search input{box-sizing:border-box;width:100%;padding:9px 12px;font:inherit;font-size:13px;color:inherit;background:none;border:0;outline:0}
.atr-list{max-height:min(460px,55vh);overflow:auto}
.atr-cams{padding:0 12px}
.atr .atr-row{display:block;width:100%;text-align:left;padding:7px 12px;border-top:1px solid rgba(255,255,255,.06)}
.atr .atr-row:hover{background:rgba(56,189,248,.12)}
.atr-dim{left:50%;top:max(16px,env(safe-area-inset-top));transform:translateX(-50%);display:flex;gap:2px;padding:3px;border-radius:99px}
.atr .atr-dim-btn{border-radius:99px;padding:5px 18px;font-weight:600;letter-spacing:.1em;color:#94a3b8}
.atr .atr-dim-btn[aria-pressed=true]{background:rgba(56,189,248,.18);color:#e0f2fe}
.atr-status{left:22px;bottom:20px;border-radius:12px;padding:8px 12px;font-size:11px;color:#94a3b8;max-width:min(300px,calc(100vw - 100px))}
.atr-card{right:70px;top:76px;width:min(330px,calc(100vw - 36px));max-height:calc(100% - 100px);overflow:auto;border-radius:18px;padding:16px}
.atr-title{font-size:17px;font-weight:700;padding-right:28px}
.atr-sub{color:#94a3b8;margin-top:2px}
.atr-card .atr-close{position:absolute;right:10px;top:10px;width:28px;height:28px;border:1px solid rgba(255,255,255,.12);border-radius:50%}
.atr-badge{display:inline-block;margin-top:8px;padding:2px 9px;border-radius:99px;font-size:10px;font-weight:700;letter-spacing:.08em;background:rgba(148,163,184,.18)}
.atr-badge.live{background:rgba(52,211,153,.2);color:#6ee7b7}
.atr-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
.atr-grid span{display:block;font-size:9.5px;letter-spacing:.1em;text-transform:uppercase;color:#64748b}
.atr-grid b{font:600 13px "JetBrains Mono",ui-monospace,monospace}
.atr-card .atr-action{margin-top:12px;border:1px solid rgba(127,227,245,.4);border-radius:99px;padding:6px 14px}
.atr-bar{margin-top:12px;height:3px;border-radius:9px;background:rgba(255,255,255,.1);overflow:hidden}
.atr-bar i{display:block;height:100%;background:#38bdf8}
.atr-station{font:600 11px "Inter",system-ui,sans-serif;color:#e2e8f0;text-shadow:0 0 3px #020a14,0 0 3px #020a14;cursor:pointer;white-space:nowrap}
.atr-stops{margin-top:12px;border-top:1px solid rgba(255,255,255,.08)}
.atr-stop{display:grid;grid-template-columns:1fr auto;gap:8px;padding:5px 0;border-bottom:1px solid rgba(255,255,255,.04)}
.atr-stop.done{color:#64748b}
.atr-stop.next{color:#7dd3fc;font-weight:600}
.atr-stop time{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11px}
@media(max-width:640px){
  .atr-search{left:12px;top:max(60px,calc(env(safe-area-inset-top) + 52px));width:calc(100vw - 156px)}
  .atr-dim{left:auto;right:16px;top:max(62px,calc(env(safe-area-inset-top) + 54px));transform:none}
  .atr .atr-dim-btn{padding:5px 14px}
  .atr-card{left:8px;right:8px;top:auto;bottom:max(8px,env(safe-area-inset-bottom));width:auto;max-height:46%}
  .atr-status{left:12px}
}`

interface Live {
  delayMin: number
  updatedAt: string
  position?: Report
}

const REPORT_MAX_AGE_MS = 10 * 60_000
const LIVE_REFRESH_MS = 5 * 60_000

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = className
  if (text) e.textContent = text
  return e
}

/** Top-down locomotive, nose up. */
function trainIcon(): ImageData {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'
  g.fill(new Path2D('M32 3C40 3 44 12 44 20V58Q44 61 41 61H23Q20 61 20 58V20C20 12 24 3 32 3Z'))
  g.globalCompositeOperation = 'destination-out'
  g.fillRect(25, 17, 14, 7)
  g.fillRect(20, 40, 24, 2.5)
  return g.getImageData(0, 0, 64, 64)
}

export function addTrains(map: MapLibreMap): () => void {
  let data: TrainData | undefined
  let geo: ReturnType<typeof makeGeometry>
  let stopped = false
  let runs: Run[] = []
  let runsAt = 0
  let drawnAt = 0
  let frameId = 0
  let dim: '2d' | '3d' = '2d'
  let view: keyof typeof VIEWS = 'Chase'
  let following = false
  let holding = false // the user's finger or mouse is down
  let settleUntil = 0
  let terrain: ReturnType<MapLibreMap['getTerrain']> = null
  let marker: Marker | undefined
  let cardAt = 0
  const maxPitch = map.getMaxPitch()
  const maxZoom = map.getMaxZoom()
  const abort = new AbortController()

  interface Selection {
    run: Run
    line: Line
    /** km along `line` of each halt */
    stopKm: number[]
    /** every station on the route with its km, for placing reports */
    nodeKm: Array<[code: string, km: number]>
    liveAt: number
    live?: Live
    liveNote?: string
    showStops: boolean
    /** eased km shown on the map, so a new report does not make the train leap */
    shownKm?: number
    shownAt?: number
  }
  let sel: Selection | undefined

  // ---- DOM ----
  const host = map.getContainer()
  const style = el('style')
  style.textContent = CSS
  document.head.append(style)
  const search = el('div', 'atr atr-search')
  const input = el('input')
  input.placeholder = 'Train number, name or station'
  input.setAttribute('aria-label', 'Search trains')
  const list = el('div', 'atr-list')
  search.append(input, list)
  const dimBar = el('div', 'atr atr-dim')
  const dimButtons = (['2d', '3d'] as const).map((id) => {
    const b = el('button', 'atr-dim-btn', id.toUpperCase())
    b.type = 'button'
    b.onclick = () => setDim(id)
    dimBar.append(b)
    return b
  })
  const paintDim = () => dimButtons.forEach((b, i) => b.setAttribute('aria-pressed', String((i ? '3d' : '2d') === dim)))
  paintDim()
  const status = el('div', 'atr atr-status', 'Loading Indian Railways timetable…')
  const card = el('div', 'atr atr-card')
  card.hidden = true
  host.append(search, dimBar, status, card)
  const tip = new Popup({ closeButton: false, closeOnClick: false, offset: 12, className: 'atr-tip' })

  // ---- map layers ----
  if (!map.hasImage('atlas-train')) map.addImage('atlas-train', trainIcon(), { pixelRatio: 2, sdf: true })
  map.addSource(ROUTE, { type: 'geojson', data: EMPTY })
  map.addSource(STOPS, { type: 'geojson', data: EMPTY })
  map.addSource(SRC, { type: 'geojson', data: EMPTY, attribution: 'Trains: timetable simulation · RailGrid India · tracks: INDIAN-SHAPEFILES' })
  map.addLayer({ id: `${ROUTE}-casing`, type: 'line', source: ROUTE, paint: { 'line-color': '#020a14', 'line-width': 6, 'line-opacity': 0.6 } })
  map.addLayer({ id: ROUTE, type: 'line', source: ROUTE, paint: { 'line-color': ['case', ['get', 'done'], '#38bdf8', '#cbd5e1'], 'line-width': 2.6 } })
  map.addLayer({ id: STOPS, type: 'circle', source: STOPS, paint: { 'circle-radius': 3.5, 'circle-color': '#08121f', 'circle-stroke-color': '#e2e8f0', 'circle-stroke-width': 1.4 } })
  map.addLayer({
    id: DOTS, type: 'circle', source: SRC, maxzoom: 6,
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 0.9, 6, 2.8], 'circle-color': ['get', 'colour'] },
  })
  map.addLayer({
    id: ICONS, type: 'symbol', source: SRC, minzoom: 6,
    layout: {
      'icon-image': 'atlas-train',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.36, 10, 0.65, 14, 0.95],
      'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'icon-color': ['get', 'colour'], 'icon-halo-color': '#020a14', 'icon-halo-width': 1.4 },
  })

  const hologram = createTrainHologram(map, () => {
    if (!sel || !data) return null
    return { stock: stockOf(sel.run.train), line: sel.line, head: headKm(sel) }
  })

  const stockOf = (train: number) => stockFor(data!.types[data!.trains[train][2]])
  const station = (train: number, stop: number) => data!.stations[geo.stopStation(train, stop)]

  // ---- positions ----
  const timesOf = (s: Selection) => data!.trains[s.run.train][5]
  const timetabled = (s: Selection, delayMin = s.live?.delayMin ?? 0) =>
    stateAt(timesOf(s), minuteOfRun(Date.now(), s.run.day) - delayMin, (leg) => s.stopKm[leg + 1] - s.stopKm[leg])
  const kmOf = (s: Selection, st: State) => s.stopKm[st.leg] + st.f * (s.stopKm[st.leg + 1] - s.stopKm[st.leg])

  /**
   * The last report, while recent enough to use. A moving train is carried on from the reported point at
   * timetable pace; a train reported at a station stays there until the timetable (with its delay) leaves.
   */
  function fromReport(s: Selection): { state: State; km: number; ageMin: number } | undefined {
    const r = s.live?.position
    if (!r) return undefined
    const at = Date.parse(s.live!.updatedAt)
    const age = Date.now() - at
    if (!(age < REPORT_MAX_AGE_MS)) return undefined
    const km = reportedKm(s.nodeKm, r, kmOf(s, timetabled(s)))
    if (km === undefined) return undefined
    const ageMin = Math.max(0, age / 60_000)
    if (r.atStation) {
      const later = kmOf(s, timetabled(s))
      if (later <= km) return { state: stateFromKm(s.stopKm, km, true, 0), km, ageMin }
      const state = timetabled(s)
      return { state, km: later, ageMin }
    }
    const delay = minuteOfRun(at, s.run.day) - minuteAtKm(timesOf(s), s.stopKm, km)
    const state = timetabled(s, delay)
    return { state, km: kmOf(s, state), ageMin }
  }

  /** Where the selected train is now. */
  function positionOf(s: Selection): { state: State; km: number; ageMin?: number } {
    const reported = fromReport(s)
    if (reported) return reported
    const state = timetabled(s)
    return { state, km: kmOf(s, state) }
  }

  /** The km drawn on the map: eases towards the estimate over a couple of seconds after a correction. */
  function headKm(s: Selection) {
    const target = positionOf(s).km
    const now = performance.now()
    const last = s.shownKm
    const dt = now - (s.shownAt ?? now)
    s.shownAt = now
    if (last === undefined || Math.abs(target - last) > 8) return (s.shownKm = target)
    return (s.shownKm = last + (target - last) * (1 - Math.exp(-dt / 700)))
  }

  function drawFleet() {
    if (!data) return
    const now = Date.now()
    if (now - runsAt > 20_000) {
      runs = activeRuns(data, now)
      runsAt = now
    }
    const zoom = map.getZoom()
    const bounds = zoom >= 8 ? map.getBounds() : undefined
    const features: FeatureCollection['features'] = []
    for (const run of runs) {
      if (sel && run.train === sel.run.train && run.day === sel.run.day) continue
      const { p, heading } = geo.locate(run, now)
      if (bounds && !bounds.contains(p)) continue
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: p },
        properties: { train: run.train, day: run.day, heading, colour: COLOURS[stockOf(run.train)] },
      })
    }
    map.getSource<GeoJSONSource>(SRC)?.setData({ type: 'FeatureCollection', features })
    status.textContent = `${runs.length.toLocaleString('en-IN')} trains running now · positions from timetable (${data.snapshot}), not GPS`
  }

  // ---- selected train ----
  /** The whole route, through every passing station. */
  function buildRoute(s: Selection) {
    const segs = data!.trains[s.run.train][4]
    const nodes = [data!.segments[segs[0]][0], ...segs.flatMap((id) => data!.segments[id].slice(1))]
    const { pts, ends } = joinHops(data!, nodes)
    s.line = makeLine(pts)
    s.nodeKm = nodes.map((n, i) => [data!.stations[n][0], s.line.km[ends[i]]])
    let at = 0
    s.stopKm = [0, ...segs.map((id) => s.line.km[ends[(at += data!.segments[id].length - 1)]])]
  }

  function drawStops(s: Selection) {
    map.getSource<GeoJSONSource>(STOPS)?.setData({
      type: 'FeatureCollection',
      features: s.stopKm.map((km) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: pointAt(s.line, km).p } })),
    })
  }

  function drawRoute(s: Selection) {
    const head = headKm(s)
    const line = (done: boolean, coords: LngLat[]) => ({ type: 'Feature' as const, properties: { done }, geometry: { type: 'LineString' as const, coordinates: coords } })
    map.getSource<GeoJSONSource>(ROUTE)?.setData({
      type: 'FeatureCollection',
      features: [line(true, slice(s.line, 0, head)), line(false, slice(s.line, head, lengthKm(s.line)))],
    })
  }

  function loadLive(s: Selection) {
    const t = data!.trains[s.run.train]
    s.liveAt = Date.now()
    if (s.run.day > istDay(Date.now())) return
    void fetch(`/api/trains/live/${t[0]}?date=${dayText(s.run.day)}`, { signal: abort.signal })
      .then((r) => r.json() as Promise<{ available?: boolean; delayMin?: number; updatedAt?: string; position?: Report; reason?: string }>)
      .then((body) => {
        if (sel !== s) return
        const ok = body.available && typeof body.delayMin === 'number'
        s.live = ok ? { delayMin: body.delayMin!, updatedAt: body.updatedAt ?? '', position: body.position } : undefined
        s.liveNote = ok ? undefined : body.reason
        drawRoute(s)
        renderCard()
      })
      .catch(() => undefined)
  }

  function select(run: Run | undefined, fly = true) {
    marker?.remove()
    marker = undefined
    hologram.hide()
    following = false
    if (!run || !data) {
      sel = undefined
      card.hidden = true
      map.setPadding({ top: 0, right: 0, bottom: 0, left: 0 })
      map.getSource<GeoJSONSource>(ROUTE)?.setData(EMPTY)
      map.getSource<GeoJSONSource>(STOPS)?.setData(EMPTY)
      leave3d()
      drawFleet()
      return
    }
    sel = { run, line: makeLine([]), stopKm: [], nodeKm: [], liveAt: 0, showStops: false }
    buildRoute(sel)
    drawStops(sel)
    drawRoute(sel)
    loadLive(sel)
    const dot = el('div')
    dot.style.cssText = `width:34px;height:34px;border:1.5px solid ${COLOURS[stockOf(run.train)]};border-radius:50%;display:grid;place-items:center;pointer-events:none;box-shadow:0 0 14px rgba(56,189,248,.5)`
    dot.innerHTML = '<svg viewBox="0 0 64 64" width="24" height="24" aria-hidden="true"><path d="M32 3C40 3 44 12 44 20V61H20V20C20 12 24 3 32 3Z" fill="#e6f6ff" stroke="#07111c" stroke-width="3"/></svg>'
    marker = new Marker({ element: dot, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(pointAt(sel.line, headKm(sel)).p).addTo(map)
    if (fly) enterView()
    renderCard()
    drawFleet()
  }

  // ---- 2D follow and 3D hologram ----
  function enterView() {
    if (!sel) return
    following = true
    const p = focus(sel)
    const { heading } = pointAt(sel.line, headKm(sel))
    // keep the train clear of the card
    const narrow = host.clientWidth <= 640
    const padding = { top: 0, left: 0, right: narrow ? 0 : 350, bottom: narrow ? Math.round(host.clientHeight * 0.42) : 0 }
    settleUntil = performance.now() + 1900
    if (dim === '3d') {
      terrain = map.getTerrain() ?? terrain
      map.setTerrain(null) // keeps the train on the rails instead of sinking into hills
      map.setMaxZoom(19)
      map.setMaxPitch(80)
      map.dragPan.disable()
      hologram.show()
      if (marker) marker.getElement().style.display = 'none'
      const v = VIEWS[view]
      map.flyTo({ center: p, zoom: v.zoom, pitch: v.pitch, bearing: heading + v.turn, padding, duration: 1800, essential: true })
    } else {
      leave3d()
      if (marker) marker.getElement().style.display = ''
      map.flyTo({ center: p, zoom: Math.max(map.getZoom(), 11), pitch: 0, padding, duration: 1800, essential: true })
    }
  }

  /** What the camera looks at: the train's head in 2D, a few cars back in 3D. */
  function focus(s: Selection): LngLat {
    return pointAt(s.line, headKm(s) - (dim === '3d' ? 0.055 : 0)).p
  }

  function leave3d() {
    hologram.hide()
    map.dragPan.enable()
    if (map.getZoom() > maxZoom) map.jumpTo({ zoom: maxZoom })
    map.setMaxZoom(maxZoom)
    if (terrain) {
      map.setTerrain(terrain)
      terrain = null
      map.easeTo({ pitch: 0, duration: 500 })
    }
    map.setMaxPitch(maxPitch)
  }

  function setDim(next: '2d' | '3d') {
    if (next === dim) return
    dim = next
    paintDim()
    if (sel) {
      enterView()
      renderCard()
    } else if (next === '3d') status.textContent = 'Select a train to see its 3D hologram'
  }

  // ---- card ----
  function renderCard() {
    if (!sel || !data) return
    const s = sel
    const [no, name, type, , , times] = data.trains[s.run.train]
    const stops = times.length / 2
    const at = positionOf(s)
    const st = at.state
    const delay = s.live?.delayMin ?? 0
    card.hidden = false
    const scroll = card.scrollTop
    card.replaceChildren()
    const close = el('button', 'atr-close', '×')
    close.setAttribute('aria-label', 'Close')
    close.onclick = () => select(undefined)
    const placed = at.ageMin !== undefined
    const lateness = delay ? `REPORTED ${delay} MIN LATE` : 'REPORTED ON TIME'
    const badge = el('div', `atr-badge${placed ? ' live' : ''}`, placed ? `FROM LIVE REPORT · ${lateness}` : s.live ? `ESTIMATED · ${lateness}` : 'SCHEDULED (SIMULATED)')
    card.append(
      close,
      el('div', 'atr-title', `${no} · ${name}`),
      el('div', 'atr-sub', `${data.types[type]} · ${station(s.run.train, 0)[1]} → ${station(s.run.train, stops - 1)[1]}`),
      badge,
    )
    const grid = el('div', 'atr-grid')
    const stat = (label: string, value: string) => {
      const d = el('div')
      d.append(el('span', '', label), el('b', '', value))
      grid.append(d)
    }
    const what = { waiting: 'Not yet departed', running: 'Running', halted: 'At station', arrived: 'Arrived' }[st.phase]
    stat('Status', what)
    stat('Est. speed', `${Math.round(st.speedKmh)} km/h`)
    stat(st.phase === 'halted' ? 'At' : 'Last', station(s.run.train, st.prevStop)[1])
    stat('Next halt', st.phase === 'arrived' ? '—' : `${station(s.run.train, st.nextStop)[1]} · ${clockText(times[2 * st.nextStop] + delay)}`)
    stat('Distance', `${Math.round(at.km)} / ${Math.round(lengthKm(s.line))} km`)
    stat('Started', dayText(s.run.day))
    const next = s.stopKm[st.nextStop]
    if (st.phase === 'running' || st.phase === 'halted') {
      const mins = Math.max(0, Math.round(times[2 * st.nextStop] + delay - minuteOfRun(Date.now(), s.run.day)))
      stat('To next halt', `${Math.max(0, Math.round(next - at.km))} km · ${mins} min`)
    }
    const bar = el('div', 'atr-bar')
    const fill = el('i')
    fill.style.width = `${Math.min(100, (100 * at.km) / Math.max(1, lengthKm(s.line)))}%`
    bar.append(fill)
    card.append(grid, bar)
    if (s.live?.updatedAt) card.append(el('div', 'atr-sub', placed ? `RailRadar report ${Math.round(at.ageMin!)} min old; position since then is estimated` : 'Delay from RailRadar'))
    else if (s.liveNote) card.append(el('div', 'atr-sub', s.liveNote))
    const follow = el('button', 'atr-action', following ? 'Following' : 'Follow train')
    follow.onclick = () => {
      enterView()
      renderCard()
    }
    const toggle = el('button', 'atr-action', s.showStops ? 'Hide halts' : `Show ${stops} halts`)
    toggle.onclick = () => {
      s.showStops = !s.showStops
      renderCard()
    }
    card.append(follow, ' ', toggle)
    if (dim === '3d') {
      for (const name of Object.keys(VIEWS) as Array<keyof typeof VIEWS>) {
        const b = el('button', 'atr-action', name === view ? `● ${name}` : name)
        b.onclick = () => {
          view = name
          enterView()
          renderCard()
        }
        card.append(b, ' ')
      }
    }
    if (s.showStops) {
      const box = el('div', 'atr-stops')
      for (let k = 0; k < stops; k++) {
        const row = el('div', `atr-stop${k < st.nextStop ? ' done' : k === st.nextStop ? ' next' : ''}`)
        const time = k === 0 ? clockText(times[1]) : k === stops - 1 ? clockText(times[2 * k]) : `${clockText(times[2 * k])} – ${clockText(times[2 * k + 1])}`
        row.append(el('span', '', `${station(s.run.train, k)[1]} (${station(s.run.train, k)[0]})`), el('time', '', time))
        box.append(row)
      }
      card.append(box)
    }
    card.scrollTop = scroll
  }

  let stations: ReturnType<typeof createStationLayer> | undefined

  // ---- search ----
  function results(q: string) {
    list.replaceChildren()
    if (!data || q.length < 2) return
    const Q = q.toUpperCase()
    const add = (text: string, run: () => void) => {
      const b = el('button', 'atr-row', text)
      b.onclick = run
      list.append(b)
    }
    const open = (train: number) => {
      const run = runFor(data!, train, Date.now())
      list.replaceChildren()
      input.blur()
      if (run) select(run)
    }
    let n = 0
    data.trains.forEach((t, i) => {
      if (n < 12 && (t[0].startsWith(Q) || (Q.length > 2 && t[1].toUpperCase().includes(Q)))) {
        add(`${t[0]} · ${t[1]}`, () => open(i))
        n++
      }
    })
    data.stations
      .map((s, i) => [s, i] as const)
      .filter(([s]) => s[0] === Q || (Q.length > 2 && s[1].toUpperCase().startsWith(Q)))
      .sort((a, b) => Number(b[0][0] === Q) - Number(a[0][0] === Q))
      .slice(0, 4)
      .forEach(([s, i]) => add(`Station: ${s[1]} (${s[0]})`, () => board(i)))
    if (!list.childElementCount) list.append(el('div', 'atr-row', 'No train or station found'))
  }

  /** Trains due at a station in the next three hours. */
  function board(index: number) {
    const [code, name, lon, lat] = data!.stations[index]
    select(undefined) // otherwise the camera would snap back to the followed train
    const now = Date.now()
    const today = istDay(now)
    const due: Array<{ wait: number; train: number; day: number; at: number }> = []
    data!.trains.forEach((t, train) => {
      const [, , , days, segs, times] = t
      for (let k = 0; k <= segs.length; k++) {
        if (geo.stopStation(train, k) !== index) continue
        const at = times[2 * k]
        for (let day = today + 1; day >= today - Math.floor(at / 1440); day--) {
          const wait = at - minuteOfRun(now, day)
          if (wait >= -2 && wait < 180 && runsOn(days, day)) due.push({ wait, train, day, at })
        }
      }
    })
    due.sort((a, b) => a.wait - b.wait)
    list.replaceChildren(el('div', 'atr-row', `${name} (${code}) · next 3 hours, scheduled`))
    const cams = el('div', 'atr-cams')
    cams.append(cameraSection(`${name} railway station`, lat, lon))
    list.append(cams)
    for (const d of due.slice(0, 40)) {
      const eta = d.wait < 1 ? 'now' : `in ${Math.round(d.wait)} min`
      const b = el('button', 'atr-row', `${clockText(d.at % 1440)}  ${data!.trains[d.train][0]} ${data!.trains[d.train][1]} · ${eta}`)
      b.onclick = () => {
        list.replaceChildren()
        select({ train: d.train, day: d.day })
      }
      list.append(b)
    }
    if (!due.length) list.append(el('div', 'atr-row', 'Nothing scheduled'))
    map.flyTo({ center: [lon, lat], zoom: 12, essential: true })
  }

  input.addEventListener('input', () => results(input.value.trim()))

  // ---- interaction ----
  const hitAt = (e: MapMouseEvent) => {
    const layers = [ICONS, DOTS].filter((id) => map.getLayer(id))
    const hit = map.queryRenderedFeatures([[e.point.x - 9, e.point.y - 9], [e.point.x + 9, e.point.y + 9]], { layers })[0]
    return hit ? { train: Number(hit.properties.train), day: Number(hit.properties.day) } : undefined
  }
  const onClick = (e: MapMouseEvent) => {
    list.replaceChildren()
    const run = hitAt(e)
    if (run) return select(run)
    const station = stations?.hitAt(e.point)
    if (station !== undefined) board(station)
  }
  const onMove = (e: MapMouseEvent) => {
    if (e.originalEvent.buttons || !data) return
    const run = hitAt(e)
    map.getCanvas().style.cursor = run ? 'pointer' : ''
    if (!run) return void tip.remove()
    tip.setLngLat(e.lngLat).setText(`${data.trains[run.train][0]} · ${data.trains[run.train][1]}`).addTo(map)
  }
  const down = () => {
    holding = true
    if (dim === '2d' && following) {
      following = false // dragging the 2D map means "let me look around"
      renderCard()
    }
  }
  const up = () => (holding = false)
  const wheel = () => (settleUntil = performance.now() + 500)
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && select(undefined)
  const canvas = map.getCanvasContainer()
  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('wheel', wheel, { passive: true })
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  window.addEventListener('keydown', onKey)
  map.on('click', onClick)
  map.on('mousemove', onMove)

  function loop() {
    if (stopped) return
    frameId = requestAnimationFrame(loop)
    if (!data || document.hidden) return
    const now = performance.now()
    const zoom = map.getZoom()
    // redraw the whole fleet often only when few trains are on screen
    if (now - drawnAt > (zoom >= 10 ? 200 : zoom >= 6 ? 1500 : 4000)) {
      drawnAt = now
      drawFleet()
    }
    if (!sel) return
    if (Date.now() - sel.liveAt > LIVE_REFRESH_MS) loadLive(sel)
    const { p, heading } = pointAt(sel.line, headKm(sel))
    marker?.setLngLat(p).setRotation(heading)
    if (following && !holding && now > settleUntil && !map.isZooming() && !map.isRotating()) {
      const to = focus(sel)
      const c = map.getCenter()
      if (Math.abs(c.lng - to[0]) > 1e-7 || Math.abs(c.lat - to[1]) > 1e-7) map.jumpTo({ center: to })
    }
    if (now - cardAt > 2000) {
      cardAt = now
      drawRoute(sel)
      if (!holding && !card.matches(':hover')) renderCard()
    }
  }

  const getJson = async (url: string) => {
    const r = await fetch(url, { signal: abort.signal })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  }
  // without the track file the trains still run, on straight lines between stations
  void Promise.all([getJson('/trains/india.json') as Promise<TrainData>, getJson('/trains/tracks.json').catch(() => undefined)])
    .then(([body, tracks]) => {
      if (stopped) return
      body.tracks = tracks
      data = body
      geo = makeGeometry(body)
      stations = createStationLayer(map, body, board)
      drawFleet()
      results(input.value.trim())
    })
    .catch((e: unknown) => {
      if (!stopped) status.textContent = `Could not load the timetable (${e instanceof Error ? e.message : 'error'})`
    })
  // open on the whole country, so every major station is visible as soon as trains are switched on
  map.flyTo({ center: [80, 22], zoom: 4.2, pitch: 0, bearing: 0, duration: 1400 })
  loop()

  return () => {
    stopped = true
    abort.abort()
    stations?.destroy()
    cancelAnimationFrame(frameId)
    canvas.removeEventListener('pointerdown', down)
    canvas.removeEventListener('wheel', wheel)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    window.removeEventListener('keydown', onKey)
    marker?.remove()
    tip.remove()
    for (const node of [search, dimBar, status, card, style]) node.remove()
    // the map may already be gone during React cleanup
    if (!map.style) return
    map.off('click', onClick)
    map.off('mousemove', onMove)
    map.setPadding({ top: 0, right: 0, bottom: 0, left: 0 })
    leave3d()
    hologram.destroy()
    for (const id of [ICONS, DOTS, STOPS, ROUTE, `${ROUTE}-casing`]) if (map.getLayer(id)) map.removeLayer(id)
    for (const id of [SRC, ROUTE, STOPS]) if (map.getSource(id)) map.removeSource(id)
  }
}
