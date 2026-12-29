// True 3D live satellite constellation system for ATLAS.
// Renders hundreds of real 3D spacecraft models (bus + dual solar wings + antenna) orbiting ABOVE
// the Earth globe using a Three.js CustomLayerInterface + InstancedMesh for silky 60 fps.
//
// Sources (100% free, no API key required):
//   - CelesTrak GP JSON (stations, starlink, weather, gps-ops, visual) with real Keplerian + GMST propagation.
//   - Automatic procedural orbital fallback if CelesTrak is slow/blocked so the 3D shell always stays alive.
import * as THREE from 'three'
import { acquireRenderer, drawScene, releaseRenderer } from '../core/engine3d'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl'
import { modelMatrix } from '../flights/flightSky'

export interface SatelliteSystem {
  setEnabled(on: boolean): void
  readonly isEnabled: boolean
  destroy(): void
}

type SatCat = 'stations' | 'starlink' | 'weather' | 'nav' | 'visual'

interface GpElement {
  OBJECT_NAME: string
  NORAD_CAT_ID: number
  EPOCH: string
  MEAN_MOTION: number // rev/day
  ECCENTRICITY: number
  INCLINATION: number // deg
  RA_OF_ASC_NODE: number // deg
  ARG_OF_PERICENTER: number // deg
  MEAN_ANOMALY: number // deg
}

interface SatRecord {
  id: number
  name: string
  cat: SatCat
  epochMs: number
  nRadS: number
  e: number
  inc: number // rad
  raan: number // rad
  argp: number // rad
  m0: number // rad
  aKm: number
  periodMin: number
  live: boolean
}

interface SatPos {
  lat: number
  lon: number
  altKm: number
  velKmS: number
}

const LAYER = 'atlas-satellites-3d'
const EARTH_R_KM = 6371.0
const MU = 398600.4418
const DEG = Math.PI / 180
const RAD = 180 / Math.PI
const TWO_PI = Math.PI * 2
const MAX_SATS = 450

const CAT_META: Record<SatCat, { label: string; color: string; group: string; limit: number }> = {
  stations: { label: 'Stations', color: '#38bdf8', group: 'stations', limit: 20 },
  starlink: { label: 'Starlink', color: '#93c5fd', group: 'starlink', limit: 220 },
  weather: { label: 'Weather', color: '#34d399', group: 'weather', limit: 45 },
  nav: { label: 'Nav', color: '#fbbf24', group: 'gps-ops', limit: 60 },
  visual: { label: 'Visual', color: '#c084fc', group: 'visual', limit: 70 },
}

/** Compress very high MEO/GEO altitudes smoothly so every shell stays visible around the globe. */
function visualAltM(altKm: number): number {
  const realM = altKm * 1000
  // LEO (~400-1200 km) exaggerated slightly (~1.9x) so it visibly floats above the atmosphere;
  // MEO/GEO compressed smoothly so GPS & weather satellites remain cleanly on screen.
  const scaledKm = Math.min(2800, 320 + Math.sqrt(Math.max(0, altKm)) * 22)
  return Math.max(realM * 0.12, scaledKm * 1000)
}

function gmst(ms: number): number {
  const jd = ms / 86_400_000 + 2440587.5
  const d = jd - 2451545.0
  const deg = (280.46061837 + 360.98564736629 * d) % 360
  return ((deg + 360) % 360) * DEG
}

function propagate(s: SatRecord, ms: number): SatPos {
  const dt = (ms - s.epochMs) / 1000
  let M = (s.m0 + s.nRadS * dt) % TWO_PI
  if (M < 0) M += TWO_PI

  let E = M
  for (let i = 0; i < 4; i++) {
    E -= (E - s.e * Math.sin(E) - M) / (1 - s.e * Math.cos(E))
  }
  const cosE = Math.cos(E)
  const sinE = Math.sin(E)
  const nu = Math.atan2(Math.sqrt(1 - s.e * s.e) * sinE, cosE - s.e)
  const r = s.aKm * (1 - s.e * cosE)
  const u = nu + s.argp

  const cosO = Math.cos(s.raan)
  const sinO = Math.sin(s.raan)
  const cosU = Math.cos(u)
  const sinU = Math.sin(u)
  const cosI = Math.cos(s.inc)
  const sinI = Math.sin(s.inc)

  const x = r * (cosO * cosU - sinO * sinU * cosI)
  const y = r * (sinO * cosU + cosO * sinU * cosI)
  const z = r * (sinU * sinI)

  const lon = (Math.atan2(y, x) - gmst(ms)) * RAD
  const wrapLon = ((((lon + 180) % 360) + 360) % 360) - 180
  const lat = Math.asin(Math.max(-1, Math.min(1, z / r))) * RAD
  return {
    lat,
    lon: wrapLon,
    altKm: Math.max(150, r - EARTH_R_KM),
    velKmS: Math.sqrt(MU * (2 / r - 1 / s.aKm)),
  }
}

function toRecord(el: GpElement, cat: SatCat): SatRecord | null {
  if (!el || !Number.isFinite(el.MEAN_MOTION) || el.MEAN_MOTION <= 0) return null
  const epochMs = Date.parse(el.EPOCH.endsWith('Z') ? el.EPOCH : `${el.EPOCH}Z`)
  if (!Number.isFinite(epochMs)) return null
  const nRadS = (el.MEAN_MOTION * TWO_PI) / 86400
  const aKm = Math.cbrt(MU / (nRadS * nRadS))
  return {
    id: el.NORAD_CAT_ID,
    name: el.OBJECT_NAME.trim(),
    cat,
    epochMs,
    nRadS,
    e: Math.min(0.85, Math.max(0, el.ECCENTRICITY || 0)),
    inc: el.INCLINATION * DEG,
    raan: el.RA_OF_ASC_NODE * DEG,
    argp: el.ARG_OF_PERICENTER * DEG,
    m0: el.MEAN_ANOMALY * DEG,
    aKm,
    periodMin: 1440 / el.MEAN_MOTION,
    live: true,
  }
}

/** Realistic backup constellation shells used only if CelesTrak is unreachable/rate-limited. */
function buildFallbackConstellation(): SatRecord[] {
  const now = Date.now()
  const out: SatRecord[] = []
  const push = (id: number, name: string, cat: SatCat, altKm: number, incDeg: number, raanDeg: number, m0Deg: number) => {
    const aKm = EARTH_R_KM + altKm
    const nRadS = Math.sqrt(MU / (aKm * aKm * aKm))
    out.push({
      id,
      name,
      cat,
      epochMs: now,
      nRadS,
      e: 0.0008,
      inc: incDeg * DEG,
      raan: raanDeg * DEG,
      argp: 0,
      m0: m0Deg * DEG,
      aKm,
      periodMin: TWO_PI / nRadS / 60,
      live: false,
    })
  }
  push(25544, 'ISS (ZARYA)', 'stations', 420, 51.6, 12, 40)
  push(48274, 'TIANGONG', 'stations', 390, 41.5, 118, 210)
  push(20580, 'HUBBLE', 'visual', 540, 28.5, 240, 125)
  // Starlink shell (220 satellites across 10 orbital planes)
  let seq = 60000
  for (let plane = 0; plane < 10; plane++) {
    for (let slot = 0; slot < 22; slot++) {
      push(seq++, `STARLINK-${1000 + plane * 22 + slot}`, 'starlink', 550, 53.0, plane * 36, slot * (360 / 22) + plane * 7)
    }
  }
  // GPS Nav shell (30 satellites)
  for (let i = 0; i < 30; i++) {
    push(40000 + i, `GPS-${i + 1}`, 'nav', 20200, 55.0, (i % 6) * 60, Math.floor(i / 6) * 72 + (i % 6) * 15)
  }
  // Weather polar shell (24 satellites)
  for (let i = 0; i < 24; i++) {
    push(50000 + i, `NOAA-${i + 1}`, 'weather', 830, 98.7, (i % 4) * 45, Math.floor(i / 4) * 60 + i * 9)
  }
  return out
}

/** Builds a clean 3D spacecraft hologram model: octagonal bus + dual solar panel wings + dish/mast. */
function buildSatelliteGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const push = (g: THREE.BufferGeometry, tintHex: number) => {
    const ng = g.index ? g.toNonIndexed() : g
    const n = ng.attributes.normal ?? (ng.computeVertexNormals(), ng.attributes.normal)
    const base = new THREE.Color(tintHex)
    const cols = new Float32Array(n.count * 3)
    for (let i = 0; i < n.count; i++) {
      const shade = 0.72 + 0.28 * Math.max(0, n.getY(i))
      cols[i * 3] = base.r * shade
      cols[i * 3 + 1] = base.g * shade
      cols[i * 3 + 2] = base.b * shade
    }
    ng.setAttribute('color', new THREE.BufferAttribute(cols, 3))
    for (const k of Object.keys(ng.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'color') ng.deleteAttribute(k)
    }
    parts.push(ng)
  }

  // Central satellite bus (hex/octagonal body)
  push(new THREE.CylinderGeometry(0.42, 0.42, 0.9, 8).rotateZ(Math.PI / 2), 0xf8fafc)
  // Left & right solar panel wings
  push(new THREE.BoxGeometry(2.4, 0.06, 0.85).translate(-1.85, 0, 0), 0xdbeafe)
  push(new THREE.BoxGeometry(2.4, 0.06, 0.85).translate(1.85, 0, 0), 0xdbeafe)
  // Wing truss booms
  push(new THREE.BoxGeometry(0.65, 0.1, 0.12).translate(-0.62, 0, 0), 0x94a3b8)
  push(new THREE.BoxGeometry(0.65, 0.1, 0.12).translate(0.62, 0, 0), 0x94a3b8)
  // Nadir antenna dish pointing down towards Earth
  push(new THREE.ConeGeometry(0.28, 0.25, 10).translate(0, -0.5, 0), 0xe2e8f0)
  // Top telemetry mast
  push(new THREE.CylinderGeometry(0.04, 0.04, 0.55, 6).translate(0, 0.52, 0), 0xffffff)

  const merged = mergeGeometries(parts, false)
  for (const p of parts) p.dispose()
  if (!merged) throw new Error('Failed to build 3D satellite geometry')
  return merged
}

const CSS = `
.asat-dock{position:absolute;top:max(16px,env(safe-area-inset-top));left:50%;transform:translateX(-50%) translateY(44px);z-index:6;
  display:flex;align-items:center;gap:4px;padding:4px 7px;border-radius:99px;
  background:rgba(8,12,20,.76);backdrop-filter:blur(22px) saturate(150%);-webkit-backdrop-filter:blur(22px) saturate(150%);
  border:1px solid rgba(255,255,255,.09);box-shadow:0 8px 28px rgba(0,0,0,.45);
  font:600 10px/1 "Inter",system-ui,sans-serif;letter-spacing:.05em;white-space:nowrap}
.asat-dock[hidden]{display:none!important}
.asat-chip{border:0;border-radius:99px;padding:5px 9px;background:transparent;color:#94a3b8;font:inherit;cursor:pointer;transition:background .15s,color .15s}
.asat-chip:hover{color:#e2e8f0}
.asat-chip.on{background:rgba(56,189,248,.18);color:#e0f2fe}
.asat-sep{width:1px;height:12px;background:rgba(255,255,255,.1);margin:0 2px}
.asat-count{font:600 9.5px/1 "JetBrains Mono",ui-monospace,monospace;color:#7dd3fc;padding:0 6px}
.asat-card{position:absolute;right:18px;top:64px;z-index:8;width:min(300px,calc(100vw - 36px));
  padding:14px 16px;border-radius:18px;color:#f1f5f9;
  background:rgba(8,12,20,.84);backdrop-filter:blur(26px) saturate(160%);-webkit-backdrop-filter:blur(26px) saturate(160%);
  border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 50px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.05);
  font:12px/1.4 "Inter",system-ui,sans-serif;animation:asat-in .2s cubic-bezier(.22,1,.36,1)}
.asat-card[hidden]{display:none!important}
@keyframes asat-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.asat-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.asat-badge{display:inline-block;padding:3px 7px;border-radius:99px;font:600 9px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:#050b12}
.asat-name{margin-top:6px;font-size:16px;font-weight:700;letter-spacing:-.01em;color:#f8fafc}
.asat-sub{font:500 10px/1.3 "JetBrains Mono",ui-monospace,monospace;color:#64748b;margin-top:2px}
.asat-close{border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.05);color:#cbd5e1;width:26px;height:26px;border-radius:50%;cursor:pointer;font-size:15px;line-height:1}
.asat-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin-top:12px;padding-top:12px;border-top:1px solid rgba(255,255,255,.07)}
.asat-k{font-size:9px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#64748b}
.asat-v{margin-top:2px;font:600 12.5px "JetBrains Mono",ui-monospace,monospace;color:#e2e8f0;font-variant-numeric:tabular-nums}
.asat-foot{margin-top:10px;font-size:9px;color:#475569}
@media(max-width:640px){
  .asat-dock{transform:translateX(-50%) translateY(42px);max-width:calc(100vw - 16px);overflow-x:auto;scrollbar-width:none}
  .asat-card{left:10px;right:10px;top:auto;bottom:max(10px,env(safe-area-inset-bottom));width:auto}
}
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export function createSatelliteSystem(map: MapLibreMap): SatelliteSystem {
  const style = el('style')
  style.textContent = CSS
  document.head.append(style)

  const dock = el('div', 'asat-dock')
  dock.hidden = true
  const card = el('aside', 'asat-card')
  card.hidden = true

  let enabled = false
  let destroyed = false
  let loaded = false
  let repaintTimer: number | undefined
  let filter: 'all' | SatCat = 'all'
  let sats: SatRecord[] = []
  let selectedId: number | undefined
  let lastCardUpdate = 0
  let renderer: THREE.WebGLRenderer | undefined

  const countEl = el('span', 'asat-count', '0')
  const filterBtns = new Map<string, HTMLButtonElement>()
  for (const [id, label] of [['all', 'All'], ['stations', 'Stations'], ['starlink', 'Starlink'], ['weather', 'Weather'], ['nav', 'Nav'], ['visual', 'Visual']] as const) {
    const b = el('button', `asat-chip${id === 'all' ? ' on' : ''}`, label)
    b.type = 'button'
    b.onclick = () => {
      filter = id
      for (const [k, btn] of filterBtns) btn.classList.toggle('on', k === id)
      map.triggerRepaint()
    }
    filterBtns.set(id, b)
    dock.append(b)
  }
  dock.append(el('span', 'asat-sep'))
  const issBtn = el('button', 'asat-chip', 'ISS')
  issBtn.type = 'button'
  issBtn.onclick = () => focusSat(25544)
  dock.append(issBtn, el('span', 'asat-sep'), countEl)
  map.getContainer().append(dock, card)

  // Three.js 3D orbital scene
  const scene = new THREE.Scene()
  const camera = new THREE.Camera()
  const satMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
  const satMesh = new THREE.InstancedMesh(buildSatelliteGeometry(), satMat, MAX_SATS)
  satMesh.count = 0
  satMesh.frustumCulled = false

  // Invisible Earth occluder so satellites behind the globe are hidden realistically
  const earth = new THREE.Mesh(new THREE.SphereGeometry(0.998, 64, 48), new THREE.MeshBasicMaterial({ colorWrite: false }))
  earth.renderOrder = -1

  // Nadir tether lines from each satellite straight down to Earth's surface
  const nadirPos = new THREE.BufferAttribute(new Float32Array(MAX_SATS * 6), 3)
  const nadirCol = new THREE.BufferAttribute(new Float32Array(MAX_SATS * 6), 3)
  const nadirGeo = new THREE.BufferGeometry().setAttribute('position', nadirPos).setAttribute('color', nadirCol)
  const nadirMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.25 })
  const nadirLines = new THREE.LineSegments(nadirGeo, nadirMat)
  nadirLines.frustumCulled = false

  // Full 3D orbital ring for the selected satellite
  const ORBIT_STEPS = 128
  const orbitPos = new THREE.BufferAttribute(new Float32Array((ORBIT_STEPS + 1) * 3), 3)
  const orbitGeo = new THREE.BufferGeometry().setAttribute('position', orbitPos)
  const orbitMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 })
  const orbitLine = new THREE.Line(orbitGeo, orbitMat)
  orbitLine.frustumCulled = false
  orbitLine.visible = false

  scene.add(earth, nadirLines, orbitLine, satMesh)

  const origin = new THREE.Vector3()
  const tmpM = new THREE.Matrix4()
  const tmpRot = new THREE.Matrix4()
  const tmpScale = new THREE.Vector3()
  const tmpA = new THREE.Vector3()
  const tmpB = new THREE.Vector3()
  const tmpCol = new THREE.Color()
  const tmpEye = new THREE.Vector3()
  const tmpProj = new THREE.Vector3()
  let placed: Array<{ sat: SatRecord; at: THREE.Vector3; pos: SatPos }> = []
  let lastOrbitId: number | undefined
  let lastOrbitAt = 0

  async function loadAll() {
    if (loaded || destroyed) return
    loaded = true
    // Show instant live orbital constellation while CelesTrak loads
    sats = buildFallbackConstellation()
    countEl.textContent = `${sats.length} sim`
    map.triggerRepaint()

    const seen = new Set<number>()
    const next: SatRecord[] = []
    const cats: SatCat[] = ['stations', 'starlink', 'weather', 'nav', 'visual']
    await Promise.all(
      cats.map(async (cat) => {
        try {
          const meta = CAT_META[cat]
          const res = await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${meta.group}&FORMAT=json`, {
            signal: AbortSignal.timeout(10_000),
          })
          if (!res.ok) return
          const rows = (await res.json()) as GpElement[]
          let count = 0
          for (const row of rows) {
            if (seen.has(row.NORAD_CAT_ID)) continue
            const rec = toRecord(row, cat)
            if (!rec) continue
            seen.add(rec.id)
            next.push(rec)
            if (++count >= meta.limit) break
          }
        } catch {
          // keep fallback if a group fails
        }
      }),
    )
    if (!destroyed && next.length >= 20) {
      sats = next
      countEl.textContent = `${sats.length} live`
      map.triggerRepaint()
    } else loaded = false // try again the next time the layer is switched on
  }

  function renderCard(sat: SatRecord, pos: SatPos) {
    const meta = CAT_META[sat.cat]
    const footprintKm = Math.round(EARTH_R_KM * Math.acos(EARTH_R_KM / (EARTH_R_KM + pos.altKm)))
    card.hidden = false
    const head = el('div', 'asat-head')
    const left = el('div')
    const badge = el('span', 'asat-badge', meta.label)
    badge.style.background = meta.color
    left.append(badge, el('div', 'asat-name', sat.name), el('div', 'asat-sub', `NORAD ${sat.id}`))
    const close = el('button', 'asat-close', '×')
    close.type = 'button'
    close.onclick = () => {
      selectedId = undefined
      card.hidden = true
      orbitLine.visible = false
    }
    head.append(left, close)

    const grid = el('div', 'asat-grid')
    const add = (k: string, v: string) => {
      const box = el('div')
      box.append(el('div', 'asat-k', k), el('div', 'asat-v', v))
      grid.append(box)
    }
    add('Altitude', `${Math.round(pos.altKm).toLocaleString()} km`)
    add('Velocity', `${pos.velKmS.toFixed(2)} km/s`)
    add('Inclination', `${(sat.inc * RAD).toFixed(1)}°`)
    add('Period', `${Math.round(sat.periodMin)} min`)
    add('Footprint', `${footprintKm.toLocaleString()} km`)
    add('Position', `${Math.abs(pos.lat).toFixed(1)}°${pos.lat >= 0 ? 'N' : 'S'} ${Math.abs(pos.lon).toFixed(1)}°${pos.lon >= 0 ? 'E' : 'W'}`)

    card.replaceChildren(
      head,
      grid,
      el('div', 'asat-foot', sat.live ? 'Live orbital telemetry: CelesTrak GP · 3D propagation' : 'Simulated orbital shell (CelesTrak unavailable)'),
    )
  }

  function focusSat(noradId: number) {
    const sat = sats.find((s) => s.id === noradId)
    if (!sat) return
    selectedId = sat.id
    const pos = propagate(sat, Date.now())
    map.flyTo({ center: [pos.lon, pos.lat], zoom: Math.max(map.getZoom(), 2.2), duration: 1100 })
    renderCard(sat, pos)
  }

  const layer: CustomLayerInterface = {
    id: LAYER,
    type: 'custom',
    renderingMode: '3d',
    onAdd(_map, gl) {
      renderer = acquireRenderer(map, gl)
    },
    onRemove() {
      releaseRenderer(map)
      renderer = undefined
    },
    render(_gl, args) {
      if (!enabled || !renderer || !sats.length) return
      const now = Date.now()
      const c = map.getCenter()
      const zoom = map.getZoom()
      const globe = args.defaultProjectionData.projectionTransition > 0.5
      origin.setFromMatrixPosition(modelMatrix(c.lng, c.lat, 0, globe))

      const mpp = (40075016 * Math.cos((c.lat * Math.PI) / 180)) / (512 * 2 ** zoom)
      const basePx = zoom < 3 ? 13 : zoom < 5 ? 18 : 26
      let count = 0
      placed = []
      let selected: SatRecord | undefined

      for (const sat of sats) {
        if (filter !== 'all' && sat.cat !== filter) continue
        if (count >= MAX_SATS) break
        const pos = propagate(sat, now)
        const altM = visualAltM(pos.altKm)
        const here = modelMatrix(pos.lon, pos.lat, altM, globe)
        const ground = modelMatrix(pos.lon, pos.lat, 0, globe)
        const isSel = sat.id === selectedId
        if (isSel) selected = sat

        const px = isSel ? basePx * 1.9 : sat.id === 25544 ? basePx * 1.6 : basePx
        const size = (px * mpp) / 4.2
        // Slowly spin each satellite around its vertical axis so the 3D solar panels catch the light
        const spin = (now / 4000 + sat.id * 0.37) % TWO_PI
        tmpM
          .makeTranslation(-origin.x, -origin.y, -origin.z)
          .multiply(here)
          .multiply(tmpRot.makeRotationY(spin))
          .scale(tmpScale.set(size, size, size))
        satMesh.setMatrixAt(count, tmpM)
        tmpCol.set(isSel ? '#ffffff' : CAT_META[sat.cat].color)
        satMesh.setColorAt(count, tmpCol)

        tmpA.setFromMatrixPosition(here).sub(origin)
        tmpB.setFromMatrixPosition(ground).sub(origin)
        nadirPos.setXYZ(count * 2, tmpA.x, tmpA.y, tmpA.z)
        nadirPos.setXYZ(count * 2 + 1, tmpB.x, tmpB.y, tmpB.z)
        nadirCol.setXYZ(count * 2, tmpCol.r, tmpCol.g, tmpCol.b)
        nadirCol.setXYZ(count * 2 + 1, tmpCol.r * 0.25, tmpCol.g * 0.25, tmpCol.b * 0.25)

        placed.push({ sat, at: tmpA.clone(), pos })
        count++
      }

      satMesh.count = count
      satMesh.instanceMatrix.needsUpdate = true
      if (satMesh.instanceColor) satMesh.instanceColor.needsUpdate = true
      nadirPos.needsUpdate = nadirCol.needsUpdate = true
      nadirGeo.setDrawRange(0, count * 2)

      // Full 3D orbital ring for selected satellite
      if (selected) {
        orbitLine.visible = true
        orbitMat.color.set(CAT_META[selected.cat].color)
        if (lastOrbitId !== selected.id || now - lastOrbitAt > 2000) {
          lastOrbitId = selected.id
          lastOrbitAt = now
          for (let i = 0; i <= ORBIT_STEPS; i++) {
            const t = now + (i / ORBIT_STEPS) * selected.periodMin * 60_000
            const p = propagate(selected, t)
            tmpA.setFromMatrixPosition(modelMatrix(p.lon, p.lat, visualAltM(p.altKm), globe)).sub(origin)
            orbitPos.setXYZ(i, tmpA.x, tmpA.y, tmpA.z)
          }
          orbitPos.needsUpdate = true
        }
        if (now - lastCardUpdate > 500) {
          lastCardUpdate = now
          renderCard(selected, propagate(selected, now))
        }
      } else {
        orbitLine.visible = false
      }

      earth.visible = globe
      earth.position.copy(origin).negate()
      drawScene(renderer, map, args, origin, scene, camera)

      // orbits move slowly on screen: about 15 repaints a second is plenty when nothing else moves
      repaintTimer ??= window.setTimeout(() => {
        repaintTimer = undefined
        if (!destroyed) map.triggerRepaint()
      }, 66)
    },
  }

  const onClick = (e: { point: { x: number; y: number } }) => {
    if (!enabled) return
    const { clientWidth: w, clientHeight: h } = map.getCanvas()
    const c = map.getCenter()
    tmpEye.setFromMatrixPosition(modelMatrix(c.lng, c.lat, 0, true))
    const globe = map.getProjection()?.type === 'globe'
    let best: { sat: SatRecord; pos: SatPos } | undefined
    let minD = 22
    for (const item of placed) {
      if (globe && tmpProj.copy(item.at).add(origin).dot(tmpEye) < 0.05) continue
      tmpProj.copy(item.at).applyMatrix4(camera.projectionMatrix)
      const d = Math.hypot(((tmpProj.x + 1) / 2) * w - e.point.x, ((1 - tmpProj.y) / 2) * h - e.point.y)
      if (d < minD) {
        minD = d
        best = item
      }
    }
    if (best) {
      selectedId = best.sat.id
      lastOrbitId = undefined
      renderCard(best.sat, best.pos)
      map.triggerRepaint()
    }
  }
  map.on('click', onClick)

  return {
    get isEnabled() {
      return enabled
    },
    setEnabled(on: boolean) {
      if (on === enabled) return
      enabled = on
      dock.hidden = !on
      if (!on) {
        card.hidden = true
        selectedId = undefined
        orbitLine.visible = false
        if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
        return
      }
      if (!map.getLayer(LAYER)) map.addLayer(layer)
      void loadAll()
      map.triggerRepaint()
    },
    destroy() {
      destroyed = true
      window.clearTimeout(repaintTimer)
      map.off('click', onClick)
      if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
      satMesh.geometry.dispose()
      satMat.dispose()
      earth.geometry.dispose()
      nadirGeo.dispose()
      nadirMat.dispose()
      orbitGeo.dispose()
      orbitMat.dispose()
      dock.remove()
      card.remove()
      style.remove()
    },
  }
}
