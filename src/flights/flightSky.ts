// Holographic selected flight, drawn on the real MapLibre globe: aircraft and flown path.
import * as THREE from 'three'
import { acquireRenderer, drawScene, options, releaseRenderer } from '../core/engine3d'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl'
import { loadAircraftModelFor } from './flightModel'
import { createStormFx } from '../weather/stormFx'

export interface SkyFrame {
  hex: string
  lat: number
  lon: number
  altFt: number
  headingDeg: number
  gsKt: number
  vrFpm: number
  trailKey: string
  trail: Array<[number, number, number]> // lon, lat, altitude ft
  icaoType?: string
  airlineIcao?: string
  callsign?: string
}

/** The airliner model, about 9 units long, nose towards -z. */
export function createAirliner() {
  // A white airliner with a soft hologram finish. Lighting is baked into the shader, so no scene lights are needed.
  const fill = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { time: { value: 0 } },
    vertexShader: `varying vec3 vN; varying vec3 vP;
      void main() { vN = normal; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float time; varying vec3 vN; varying vec3 vP;
      void main() {
        vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
        float sun = max(dot(n, normalize(vec3(0.4, 0.85, -0.35))), 0.0);
        vec3 c = mix(vec3(0.46, 0.53, 0.62), vec3(0.9, 0.93, 0.96), n.y * 0.5 + 0.5) + sun * 0.12;
        c += vec3(0.02, 0.06, 0.09) * pow(1.0 - abs(n.y), 3.0); // cool rim on the flanks
        c *= 0.975 + 0.025 * sin(vP.z * 14.0 - time * 2.0);
        gl_FragColor = vec4(c, 1.0);
      }`,
  })
  const wire = new THREE.LineBasicMaterial({ color: 0xbfe9ff, transparent: true, opacity: 0.28 })
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>()
  const edges: THREE.BufferGeometry[] = []
  const part = (geo: THREE.BufferGeometry, x = 0, y = 0, z = 0, material: THREE.Material = fill) => {
    geo.translate(x, y, z)
    if (material === fill) edges.push(new THREE.EdgesGeometry(geo, 40))
    const list = groups.get(material) ?? []
    list.push(geo.index ? geo.toNonIndexed() : geo)
    groups.set(material, list)
  }
  const solid = (color: number) => new THREE.MeshBasicMaterial({ color })
  const glass = solid(0x172a3d)
  const metal = solid(0x8f9dab)
  /** One wing or tail surface from [x, z] points, with rounded edges; `rise` tilts it up towards the tip. */
  const surface = (pts: number[][], side: number, depth: number, rise: number) => {
    const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x * side, z)))
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: depth / 2, bevelSize: 0.04, bevelSegments: 2 }).rotateX(Math.PI / 2)
    const p = geo.attributes.position
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + Math.abs(p.getX(i)) * rise)
    geo.computeVertexNormals()
    return geo
  }
  const lathe = (profile: number[][], segments = 28) =>
    new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments).rotateX(Math.PI / 2)
  // fuselage, nose towards -z (north), with an upswept tail cone
  const hull = lathe([[0, -4.6], [0.16, -4.47], [0.3, -4.15], [0.42, -3.6], [0.47, -2.8], [0.47, 2], [0.41, 3], [0.27, 3.8], [0.12, 4.35], [0, 4.55]], 32)
  const hp = hull.attributes.position
  for (let i = 0; i < hp.count; i++) hp.setY(i, hp.getY(i) + Math.max(0, hp.getZ(i) - 2) * 0.11)
  hull.computeVertexNormals()
  part(hull)
  for (const s of [-1, 1]) {
    part(surface([[0.2, -1.25], [1.7, -0.35], [4.7, 1.45], [4.7, 1.82], [1.7, 0.72], [0.2, 0.8]], s, 0.08, 0.09), 0, -0.2)
    part(surface([[0.1, 2.95], [1.9, 4.2], [1.9, 4.5], [0.1, 4.05]], s, 0.05, 0.08), 0, 0.16)
    // winglet
    part(new THREE.BoxGeometry(0.05, 0.6, 0.3).rotateX(0.7), s * 4.72, 0.5, 1.83)
    // engine: pylon, nacelle, intake lip, fan, spinner and exhaust
    const x = s * 1.65
    part(new THREE.BoxGeometry(0.07, 0.3, 0.8), x, -0.22, 0)
    part(lathe([[0.27, -0.72], [0.33, -0.45], [0.32, 0.15], [0.22, 0.62]]), x, -0.56, -0.15)
    part(new THREE.TorusGeometry(0.27, 0.035, 8, 28), x, -0.56, -0.87, metal)
    part(new THREE.CircleGeometry(0.26, 24), x, -0.56, -0.82, glass)
    part(new THREE.ConeGeometry(0.08, 0.18, 12).rotateX(-Math.PI / 2), x, -0.56, -0.91, metal)
    part(new THREE.ConeGeometry(0.17, 0.5, 16).rotateX(Math.PI / 2), x, -0.56, 0.62, metal)
  }
  part(surface([[0.35, 2.35], [2.05, 4.1], [2.05, 4.65], [0.45, 4.25]], 1, 0.06, 0).rotateZ(Math.PI / 2), -0.03)
  // windscreen band and two rows of cabin windows (one instanced mesh, so one draw call)
  part(new THREE.CylinderGeometry(0.385, 0.315, 0.22, 24, 1, true, Math.PI * 0.68, Math.PI * 0.64).rotateX(Math.PI / 2), 0, 0.015, -3.86, glass)
  const panes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.02, 0.085, 0.07), glass, 68)
  for (let i = 0; i < 68; i++) panes.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i % 2 ? 0.468 : -0.468, 0.08, -2.75 + Math.floor(i / 2) * 0.145))
  part(new THREE.SphereGeometry(0.075, 8, 8), -4.72, 0.22, 1.6, solid(0xff3030)) // port light
  part(new THREE.SphereGeometry(0.075, 8, 8), 4.72, 0.22, 1.6, solid(0x30ff60)) // starboard light

  const plane = new THREE.Group()
  plane.matrixAutoUpdate = false
  for (const [material, list] of groups) plane.add(new THREE.Mesh(mergeGeometries(list), material))
  plane.add(new THREE.LineSegments(mergeGeometries(edges), wire), panes)
  return { plane, fill, materials: [fill, wire, glass, metal] }
}

const LAYER = 'atlas-hologram'
const MAX_TILT = 150 // past 90 the camera is under the aircraft, looking up
// a few altitude colours (feet), blending smoothly from each one to the next
const STOPS: Array<[number, string]> = [[0, '#ff6a1f'], [10000, '#ffe600'], [20000, '#35f06a'], [30000, '#16d9ff'], [40000, '#c45cff']]
export const colour = (ft: number) => {
  const i = STOPS.findIndex((s) => ft < s[0])
  if (i === 0) return new THREE.Color(STOPS[0][1])
  if (i < 0) return new THREE.Color(STOPS[STOPS.length - 1][1])
  const [lo, a] = STOPS[i - 1]
  const [hi, b] = STOPS[i]
  return new THREE.Color(a).lerp(new THREE.Color(b), (ft - lo) / (hi - lo))
}
/** A vertical altitude scale: the higher on the bar, the higher the aircraft. */
export function createAltitudeLegend() {
  const el = (css: string, text = '') => {
    const e = document.createElement('div')
    e.style.cssText = css
    e.textContent = text
    return e
  }
  // no `display` on the root, or it would override the `hidden` attribute
  const root = el(
    'position:absolute;top:76px;left:18px;z-index:4;padding:10px 12px;border-radius:12px;' +
      'background:rgba(8,12,20,.68);backdrop-filter:blur(18px) saturate(140%);-webkit-backdrop-filter:blur(18px) saturate(140%);' +
      'border:1px solid rgba(255,255,255,.08);box-shadow:0 8px 32px rgba(0,0,0,.35);' +
      'color:#cbd5e1;font:10px/1 "Inter",system-ui,sans-serif;font-variant-numeric:tabular-nums;pointer-events:none;letter-spacing:.04em',
  )
  const scale = el('position:relative;height:104px;width:54px;margin-top:10px')
  const colours = STOPS.map(([ft, hex]) => `${hex} ${(ft / 40000) * 100}%`).join()
  scale.append(el(`position:absolute;left:0;top:0;bottom:0;width:3px;border-radius:99px;background:linear-gradient(to top,${colours})`))
  for (const [ft] of STOPS)
    scale.append(el(`position:absolute;left:10px;bottom:${(ft / 40000) * 100}%;transform:translateY(50%);white-space:nowrap;color:#94a3b8`, ft ? `${(ft / 1000).toFixed(0)}k` : 'GND'))
  root.append(el('font-weight:600;color:#e2e8f0;text-transform:uppercase;letter-spacing:.12em;font-size:9px', 'Alt · ft'), scale)
  return root
}

const EARTH_M = 6371008.8

/** Places a model given in metres (x east, y up, z south) on the map. Uses only public MapLibre API. */
export function modelMatrix(lon: number, lat: number, alt: number, globe: boolean) {
  return modelMatrixInto(new THREE.Matrix4(), lon, lat, alt, globe)
}

/** Same as modelMatrix, but writes into an existing matrix, so thousands of aircraft cost no garbage. */
export function modelMatrixInto(out: THREE.Matrix4, lon: number, lat: number, alt: number, globe: boolean) {
  if (!globe) {
    const c = MercatorCoordinate.fromLngLat([lon, lat], alt)
    const s = c.meterInMercatorCoordinateUnits()
    return out.set(s, 0, 0, c.x, 0, 0, s, c.y, 0, s, 0, c.z ?? 0, 0, 0, 0, 1)
  }
  // MapLibre's globe is a unit sphere with y through the north pole.
  // This is RotY(lon) * RotX(-lat) * T(0, 0, 1 + alt / R) * RotX(90°) * scale(1 / R), written out.
  const l = (lon * Math.PI) / 180
  const p = (lat * Math.PI) / 180
  const cl = Math.cos(l)
  const sl = Math.sin(l)
  const cp = Math.cos(p)
  const sp = Math.sin(p)
  const r = 1 + alt / EARTH_M
  const k = 1 / EARTH_M
  return out.set(
    cl * k, sl * cp * k, sp * sl * k, sl * cp * r,
    0, sp * k, -cp * k, sp * r,
    -sl * k, cl * cp * k, sp * cl * k, cl * cp * r,
    0, 0, 0, 1,
  )
}

export function createSkyView(map: MapLibreMap, getFrame: () => SkyFrame | null) {
  let globe = true
  const model = (lon: number, lat: number, alt: number) => modelMatrix(lon, lat, alt, globe)

  const scene = new THREE.Scene()
  const camera = new THREE.Camera()
  let renderer: THREE.WebGLRenderer | undefined

  const fallbackAirliner = createAirliner()
  let plane: THREE.Group = fallbackAirliner.plane
  const { fill, materials } = fallbackAirliner
  let destroyed = false
  let usingCustomModel = false
  let modelKey = ''

  // Lighting for the loaded GLB model (MeshBasicMaterial objects in the scene ignore lights).
  const hemi = new THREE.HemisphereLight(0xf1f7ff, 0x334155, 1.75)
  const keyLight = new THREE.DirectionalLight(0xfffaf0, 2.4)
  keyLight.position.set(1.4, 2.4, 1.6)
  const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.0)
  rimLight.position.set(-1.8, 0.8, -1.6)
  scene.add(hemi, keyLight, rimLight)
  // light directions are defined as east / up / south, then turned to match where the aircraft is
  const rig = [hemi, keyLight, rimLight].map((light) => ({ light, local: light.position.clone().normalize() }))

  function ensureModelFor(f: SkyFrame) {
    const key = `${f.icaoType ?? ''}|${f.airlineIcao ?? ''}|${f.callsign?.slice(0, 3) ?? ''}`
    if (key === modelKey) return
    modelKey = key
    void loadAircraftModelFor({ icaoType: f.icaoType, airlineIcao: f.airlineIcao, callsign: f.callsign })
      .then((instance) => {
        if (destroyed || modelKey !== key) return
        const next = new THREE.Group()
        next.matrixAutoUpdate = false
        next.add(instance)
        next.matrix.copy(plane.matrix)
        next.matrixWorldNeedsUpdate = true
        scene.remove(plane)
        if (!usingCustomModel) plane.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
        plane = next
        usingCustomModel = true
        scene.add(plane)
        map.triggerRepaint()
      })
      .catch((err: unknown) => {
        console.warn('Failed to load 3D aircraft model, keeping fallback model:', err)
      })
  }

  // The path is one continuous tube + a crisp glowing centerline filament for accurate trajectory reading.
  const ribbon = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
  const path = new THREE.Mesh(new THREE.BufferGeometry(), ribbon)
  const tail = new THREE.Mesh(new THREE.BufferGeometry(), ribbon) // last report to the aircraft, redrawn every frame
  const uWidth = { value: 0 }
  ribbon.onBeforeCompile = (shader) => {
    shader.uniforms.uWidth = uWidth
    shader.vertexShader = 'attribute vec3 aSide;\nuniform float uWidth;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += aSide * uWidth;')
  }
  const coreMat = new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.85 })
  const pathCore = new THREE.Line(new THREE.BufferGeometry(), coreMat)
  const tailCore = new THREE.Line(new THREE.BufferGeometry(), coreMat)
  const sheet = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide })
  const wall = new THREE.Mesh(new THREE.BufferGeometry(), sheet)
  const tailWall = new THREE.Mesh(new THREE.BufferGeometry(), sheet)
  // invisible globe: hides whatever is round the far side of the Earth
  const earth = new THREE.Mesh(new THREE.SphereGeometry(0.999, 64, 48), new THREE.MeshBasicMaterial({ colorWrite: false }))
  earth.renderOrder = -1
  scene.add(earth, wall, tailWall, path, tail, pathCore, tailCore, plane)
  const storm = createStormFx(map)
  scene.add(storm.group)
  // ---- camera state ----
  const FLY_MS = 2400
  // zoom steps in from the framing that shows the whole height, with the aircraft's size in pixels
  const LEVELS = [{ name: 'Close', boost: 3, px: 56 }, { name: 'Mid', boost: 1.5, px: 40 }, { name: 'Far', boost: 0, px: 28 }]
  let level = 0
  let boost = 3
  let shipPx = 56
  // Zoom for the aircraft only: it grows or shrinks in place, while the ground, the path and the camera stay as they are
  let planeScale = 1
  let planeShown = 1 // eased towards planeScale so zooming is smooth
  const PLANE_MIN = 0.6
  const PLANE_MAX = 9
  const maxZoom = map.getMaxZoom()
  let readout: HTMLElement | undefined
  const showScale = () => {
    if (readout) readout.textContent = `${planeScale.toFixed(planeScale < 10 ? 1 : 0)}×`
  }
  const zoomModel = (factor: number) => {
    planeScale = Math.max(PLANE_MIN, Math.min(PLANE_MAX, planeScale * factor))
    showScale()
    map.triggerRepaint()
  }
  let active = false
  let full = false // showing the whole path instead of flying with the aircraft
  let raf = 0
  let frameNow: SkyFrame | null = null // one position per frame for both camera and drawing, so they cannot jitter
  const cam = { zoom: 12, pitch: 60, alt: 0, heading: 0 }
  // the fly-in: where it started from, and how far it has to pull back on the way
  const fly = { at: 0, zoom: 0, pitch: 0, bearing: 0, dLon: 0, dLat: 0, dip: 0 }
  let flat = false
  let last = 0
  let terrain: ReturnType<MapLibreMap['getTerrain']> = null
  let tailKey = ''
  // attitude comes only from the live data: climb rate gives pitch, rate of turn gives bank
  const att = { pitch: 0, bank: 0, rate: 0, heading: 0, at: 0 }
  const dropGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
  const white = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 })
  const drop = new THREE.Line(dropGeo, white)
  const foot = new THREE.Mesh(
    new THREE.RingGeometry(0.75, 1, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
  )
  foot.matrixAutoUpdate = false
  drop.frustumCulled = foot.frustumCulled = false
  scene.add(drop, foot)

  /** Zoom at which the aircraft's height fills about a third of the screen, so higher really looks higher. */
  const lockZoom = (altM: number, lat: number) =>
    Math.max(9, Math.min(14.3, Math.log2((40075016 * Math.cos((lat * Math.PI) / 180) * map.getContainer().clientHeight * 0.35) / (512 * Math.max(300, altM)))))
  const sharp = Math.min(window.devicePixelRatio || 1, window.matchMedia('(pointer: coarse)').matches ? 1.75 : 2)
  let look = 0 // how far you have turned your head from straight ahead
  let tilt = 72
  let exaggerate = 1 // true height while flying; taller in the full path view
  const origin = new THREE.Vector3()
  let built = ''

  /** Builds a tube + bright centerline through [lon, lat, altitude ft] points, `width` across in world units. */
  /** Overwrites the GPU buffers in place; new ones are made only when the size changes. */
  function put(obj: THREE.Mesh | THREE.Line, data: Record<string, [number[], number]>, index?: number[]) {
    const same = Object.entries(data).every(([name, [values]]) => obj.geometry.getAttribute(name)?.array.length === values.length)
    if (!same) {
      obj.geometry.dispose()
      obj.geometry = new THREE.BufferGeometry()
      for (const [name, [values, n]] of Object.entries(data)) obj.geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, n))
      if (index) obj.geometry.setIndex(index)
    } else
      for (const [name, [values]] of Object.entries(data)) {
        const attr = obj.geometry.getAttribute(name) as THREE.BufferAttribute
        attr.array.set(values)
        attr.needsUpdate = true
      }
    obj.frustumCulled = false
  }

  function build(
    mesh: THREE.Mesh,
    under: THREE.Mesh,
    core: THREE.Line,
    trail: SkyFrame['trail'],
    smooth: boolean,
  ) {
    // altitude is scaled to the size of a degree, or it would dominate the curve and bend it sideways
    const FT = 100000
    const fixes: THREE.Vector3[] = []
    for (const [lon, lat, ft] of trail) {
      const prev = fixes[fixes.length - 1]
      const x = prev ? prev.x + ((((lon - prev.x) % 360) + 540) % 360) - 180 : lon
      if (!prev || Math.abs(x - prev.x) + Math.abs(lat - prev.y) > 1e-5) fixes.push(new THREE.Vector3(x, lat, ft / FT))
    }
    const samples: THREE.Vector3[] = fixes.slice(0, 1)
    if (fixes.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(fixes, false, 'centripetal')
      for (let i = 1; i < fixes.length; i++) {
        const [a, b] = [fixes[i - 1], fixes[i]]
        const steps = smooth ? Math.min(16, Math.max(4, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.05))) : 1
        for (let s = 1; s <= steps; s++) {
          const v = s === steps ? b.clone() : curve.getPoint((i - 1 + s / steps) / (fixes.length - 1))
          v.z = Math.max(Math.min(a.z, b.z), Math.min(Math.max(a.z, b.z), v.z))
          samples.push(v)
        }
      }
    }
    const points = samples.map((v) => new THREE.Vector3().setFromMatrixPosition(model(v.x, v.y, Math.max(0, v.z * FT) * 0.3048 * exaggerate)).sub(origin))
    const SIDES = 6
    const pos: number[] = []
    const sides: number[] = []
    const col: number[] = []
    const corePos: number[] = []
    const index: number[] = []
    points.forEach((p, i) => {
      corePos.push(p.x, p.y, p.z)
      const dir = points[Math.min(i + 1, points.length - 1)].clone().sub(points[Math.max(i - 1, 0)])
      if (dir.lengthSq() < 1e-20) dir.set(1, 0, 0)
      else dir.normalize()
      const up = globe ? p.clone().add(origin).normalize() : new THREE.Vector3(0, 0, 1)
      const side = dir.clone().cross(up)
      if (side.lengthSq() < 1e-20) side.set(0, 1, 0)
      else side.normalize()
      const top = side.clone().cross(dir).normalize()
      const c = colour(samples[i].z * FT)
      for (let k = 0; k < SIDES; k++) {
        const angle = (k / SIDES) * Math.PI * 2
        pos.push(p.x, p.y, p.z)
        sides.push(...side.clone().multiplyScalar(Math.cos(angle) / 2).addScaledVector(top, Math.sin(angle) / 2).toArray())
        col.push(...c.toArray())
        if (i === 0) continue
        const a = (i - 1) * SIDES + k
        const b = (i - 1) * SIDES + ((k + 1) % SIDES)
        index.push(a, b, a + SIDES, b, b + SIDES, a + SIDES)
      }
    })
    // one see-through sheet, strongest at the path and fading towards the ground
    const wallPos: number[] = []
    const wallCol: number[] = []
    const wallIndex: number[] = []
    points.forEach((p, i) => {
      const v = samples[i]
      const foot = new THREE.Vector3().setFromMatrixPosition(model(v.x, v.y, 0)).sub(origin)
      const c = colour(v.z * FT)
      wallPos.push(...p.toArray(), ...foot.toArray())
      wallCol.push(c.r, c.g, c.b, 0.34, c.r, c.g, c.b, 0.04)
      const a = (i - 1) * 2
      if (i > 0) wallIndex.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    })
    put(under, { position: [wallPos, 3], color: [wallCol, 4] }, wallIndex)
    put(mesh, { position: [pos, 3], color: [col, 3], aSide: [sides, 3] }, index)
    put(core, { position: [corePos, 3] })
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
      const f = frameNow ?? getFrame()
      if (!f || !renderer) return
      ensureModelFor(f)
      const zoom = map.getZoom()
      globe = args.defaultProjectionData.projectionTransition > 0.5
      const altFt = full ? f.altFt : cam.alt / 0.3048
            const metresPerPx = (40075016 * Math.cos((f.lat * Math.PI) / 180)) / (512 * 2 ** zoom)
      const size = (Math.max(full ? 16 : shipPx * planeShown * (mobile() ? 0.7 : 1), 40 / metresPerPx) * metresPerPx) / 9
      const groundM = map.queryTerrainElevation([f.lon, f.lat]) ?? 0 // 0 while terrain is off
      const hereM = Math.max(Math.max(0, altFt) * 0.3048 * exaggerate, groundM + size)
      const here = model(f.lon, f.lat, hereM)
      const unit = globe ? 1 / EARTH_M : MercatorCoordinate.fromLngLat([f.lon, f.lat]).meterInMercatorCoordinateUnits()
      const width = 2.8 * metresPerPx * unit
      // the recorded path must end behind the drawn aircraft, or the last piece runs back over it
      const ahead = ([lon, lat]: number[]) => {
        const east = ((((lon - f.lon + 540) % 360) - 180) * Math.cos((f.lat * Math.PI) / 180))
        const north = lat - f.lat
        const h = (f.headingDeg * Math.PI) / 180
        return Math.hypot(east, north) < 0.7 && east * Math.sin(h) + north * Math.cos(h) > -0.0015
      }
      let end = f.trail.length
      while (end > 0 && ahead(f.trail[end - 1])) end--
      const key = `${f.trailKey}:${end}:${exaggerate}:${globe}`
      if (key !== built) {
        built = key
        origin.setFromMatrixPosition(here)
        build(path, wall, pathCore, f.trail.slice(0, end), true) // copied only when the path really changed
      }
      uWidth.value = width
      const frame = model(f.lon, f.lat, 0)
      for (const { light, local } of rig) light.position.copy(local).transformDirection(frame)
      const last = end > 0 ? f.trail[end - 1] : undefined
      const moved = `${built}:${f.lon.toFixed(5)}:${f.lat.toFixed(5)}:${Math.round(hereM)}`
      if (moved !== tailKey) {
        tailKey = moved
        build(tail, tailWall, tailCore, last ? [last, [f.lon, f.lat, hereM / 0.3048 / exaggerate]] : [], false)
      }
      const heading = full ? f.headingDeg : cam.heading
      storm.update({
        show: !full, lat: f.lat, lon: f.lon, altM: Math.max(0, altFt) * 0.3048, headingDeg: heading, gsKt: f.gsKt,
        cameraM: 1.5 * map.getContainer().clientHeight * metresPerPx,
        origin,
        place: new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z).multiply(here),
      })
      hemi.intensity = 1.75 + storm.flash * 4
      plane.matrix
        .makeTranslation(-origin.x, -origin.y, -origin.z)
        .multiply(here)
        .multiply(new THREE.Matrix4().makeRotationY((-heading * Math.PI) / 180))
        .multiply(new THREE.Matrix4().makeRotationX(att.pitch + storm.shake.pitch))
        .multiply(new THREE.Matrix4().makeRotationZ(-att.bank - storm.shake.roll))
        .scale(new THREE.Vector3(size, size, size))
      plane.matrixWorldNeedsUpdate = true
      const ground = model(f.lon, f.lat, 0)
      const top = new THREE.Vector3().setFromMatrixPosition(here).sub(origin)
      const base = new THREE.Vector3().setFromMatrixPosition(ground).sub(origin)
      dropGeo.attributes.position.array.set([...top.toArray(), ...base.toArray()])
      dropGeo.attributes.position.needsUpdate = true
      const spot = 9 * metresPerPx
      foot.matrix.makeTranslation(-origin.x, -origin.y, -origin.z).multiply(ground).scale(new THREE.Vector3(spot, spot, spot))
      foot.matrixWorldNeedsUpdate = true
      drop.visible = foot.visible = !full && options.altitudeLines
      earth.position.copy(origin).negate()
      earth.visible = globe
      if (!usingCustomModel) fill.uniforms.time.value = performance.now() / 1000
      storm.prerender(renderer, args.defaultProjectionData.mainMatrix as unknown as number[])
      drawScene(renderer, map, args, origin, scene, camera)
    },
  }

  // ---- controls ----
  const box = map.getCanvasContainer()
  const pointers = new Map<number, [number, number]>()
  let dragged = 0
  const mobile = () => map.getContainer().clientWidth <= 600
  // keep the aircraft clear of the flight card: beside it on desktop, above it on phones
  const padding = () => ({ top: 0, left: 0, right: mobile() ? 0 : 356, bottom: mobile() ? map.getContainer().clientHeight * 0.45 : 0 })
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

  const legend = createAltitudeLegend()

  const views = document.createElement('div')
  views.className = 'atlas-views'
  views.style.cssText =
    'position:absolute;bottom:20px;left:50%;transform:translateX(-50%);z-index:7;display:flex;gap:2px;padding:4px;border-radius:99px;' +
    'background:rgba(8,12,20,.72);' +
    'border:1px solid rgba(255,255,255,.09);box-shadow:0 10px 32px rgba(0,0,0,.42);color:#cbd5e1;font:500 11.5px "Inter",system-ui,sans-serif;white-space:nowrap;letter-spacing:.02em'
  const buttons = [...LEVELS.map((l) => l.name), 'Full path'].map((text, i) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = text
    b.style.cssText = 'border:0;border-radius:99px;padding:7px 14px;color:inherit;font:inherit;cursor:pointer;transition:background .18s ease,color .18s ease'
    b.onclick = () => {
      if (i === LEVELS.length) return showFullPath()
      level = i
      // already locked on: just glide to the new distance, keeping the viewing angle
      if (full) chase()
      else mark(i)
    }
    views.append(b)
    return b
  })
  for (const [text, label, factor] of [['−', 'Make the aircraft smaller', 1 / 1.35], ['+', 'Make the aircraft bigger', 1.35]] as const) {
    if (factor > 1) {
      readout = document.createElement('span')
      readout.style.cssText = 'align-self:center;min-width:34px;text-align:center;font:600 10.5px "JetBrains Mono",ui-monospace,monospace;color:#7dd3fc;font-variant-numeric:tabular-nums'
      readout.title = 'Aircraft zoom'
      views.append(readout)
      showScale()
    }
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = text
    b.setAttribute('aria-label', label)
    b.style.cssText = 'border:0;border-radius:99px;padding:7px 12px;background:transparent;color:inherit;font:inherit;font-size:15px;cursor:pointer'
    b.onclick = () => zoomModel(factor)
    views.append(b)
  }
  const mark = (n: number) =>
    buttons.forEach((b, i) => {
      const on = i === n
      b.style.background = on ? 'rgba(56,189,248,.18)' : 'transparent'
      b.style.color = on ? '#e0f2fe' : '#94a3b8'
    })

  const down = (e: PointerEvent) => {
    if (!active || full) return
    if (!pointers.size) dragged = 0
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  }
  const move = (e: PointerEvent) => {
    const o = pointers.get(e.pointerId)
    if (!o) return
    if (pointers.size === 2) {
      // pinch: compare the finger spread before and after this movement
      const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1]
      const before = Math.hypot(o[0] - other[0], o[1] - other[1])
      if (before > 10) zoomModel(Math.hypot(e.clientX - other[0], e.clientY - other[1]) / before)
      dragged += 10 // a pinch is never a click
    }
    if (pointers.size === 1) {
      look += (e.clientX - o[0]) * 0.3
      tilt = clamp(tilt - (e.clientY - o[1]) * 0.35, 10, MAX_TILT)
      dragged += Math.abs(e.clientX - o[0]) + Math.abs(e.clientY - o[1])
    }
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  }
  const up = (e: PointerEvent) => void pointers.delete(e.pointerId)
  const wheel = (e: WheelEvent) => {
    if (!active || full) return
    e.preventDefault()
    zoomModel(Math.exp(-e.deltaY * 0.0015))
  }
  box.addEventListener('pointerdown', down)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  box.addEventListener('wheel', wheel, { passive: false })

  function gestures(on: boolean) {
    for (const h of [map.dragPan, map.dragRotate, map.scrollZoom, map.boxZoom, map.doubleClickZoom, map.touchZoomRotate, map.touchPitch, map.keyboard]) {
      if (on) h.enable()
      else h.disable()
    }
    box.style.touchAction = on ? '' : 'none' // stop the phone browser taking over a look-around swipe
  }

  /** Locks the camera on the aircraft: you can turn your view around it, but not zoom or pan. */
  function chase() {
    const f = getFrame()
    if (!f) return
    savedSky ??= map.getSky()
    const dark = '#05080f'
    map.setSky({ 'sky-color': dark, 'horizon-color': dark, 'fog-color': dark, 'sky-horizon-blend': 0, 'horizon-fog-blend': 0, 'fog-ground-blend': 1, 'atmosphere-blend': 0 })
    const c = map.getCenter()
    map.stop()
    fly.at = last = performance.now()
    fly.zoom = map.getZoom()
    fly.pitch = map.getPitch()
    fly.dLon = ((((c.lng - f.lon) % 360) + 540) % 360) - 180
    fly.dLat = c.lat - f.lat
    // for a long hop, pull back on the way instead of sweeping across the ground up close
    const fits = Math.log2((600 * 360) / (512 * Math.max(0.01, Math.hypot(fly.dLon, fly.dLat))))
    fly.dip = Math.max(0, Math.min(fly.zoom, lockZoom(f.altFt * 0.3048, f.lat) + LEVELS[level].boost) - Math.max(3, fits))
    cam.alt = f.altFt * 0.3048
    cam.heading = f.headingDeg
    fly.bearing = ((((map.getBearing() - cam.heading) % 360) + 540) % 360) - 180
    flat = map.getProjection()?.type === 'mercator'
    full = false
    look = 0
    tilt = 80
    att.pitch = att.bank = att.rate = 0
    att.heading = f.headingDeg
    att.at = performance.now()
    exaggerate = 1
    mark(level)
    boost = LEVELS[level].boost
    shipPx = LEVELS[level].px
    gestures(false)
    legend.hidden = mobile()
    views.style.top = mobile() ? 'max(64px, calc(env(safe-area-inset-top) + 56px))' : ''
    views.style.bottom = mobile() ? '' : '20px'
    // 3D terrain is the costliest thing to redraw while the camera moves every frame
    terrain = map.getTerrain() ?? terrain
    map.setTerrain(null)
    // Keep HiDPI sharpness so the 3D aircraft model looks crisp and never blurry
    map.setPixelRatio(sharp)
    map.setMaxPitch(MAX_TILT)
    map.setMaxZoom(19) // the closest view already uses the usual limit
  }

  /** The whole recorded path in 3D on the globe, seen from one side. */
  function showFullPath() {
    const f = getFrame()
    if (!f) return
    full = true
    frameNow = null
    restoreSky()
    pointers.clear()
    mark(LEVELS.length)
    gestures(true)
    map.setPixelRatio(sharp)
    if (terrain) map.setTerrain(terrain)
    map.setProjection({ type: 'globe' })
    map.setCenterClampedToGround(true)
    map.setMaxPitch(85)
    const unit = ([lon, lat]: number[]) => new THREE.Vector3().setFromMatrixPosition(modelMatrix(lon, lat, 0, true))
    const points = [...f.trail.map(unit), unit([f.lon, f.lat])]
    const mid = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).normalize()
    const spread = clamp(Math.max(...points.map((p) => mid.angleTo(p))), 0.003, 1.4)
    const lat = Math.asin(mid.y)
    const lon = Math.atan2(mid.x, mid.z)
    const room = Math.max(200, Math.min(map.getContainer().clientWidth - padding().right, map.getContainer().clientHeight))
    const zoom = clamp(Math.log2((0.32 * room * 2 * Math.PI * Math.cos(lat)) / (512 * Math.sin(spread))), 2, 9.5)
    // tall enough that the highest point stands about 90 px above the ground
    const top = Math.max(1000, f.altFt, ...f.trail.map((p) => p[2])) * 0.3048
    exaggerate = Math.round(clamp((90 * 40075016 * Math.cos(lat)) / (512 * 2 ** zoom) / top, 1, 40))
    // look across the line from the first report to the aircraft
    const start = f.trail[0] ?? [f.lon, f.lat, 0]
    const course = (Math.atan2((((f.lon - start[0] + 540) % 360) - 180) * Math.cos(lat), f.lat - start[1]) * 180) / Math.PI
    map.flyTo({ center: [(lon * 180) / Math.PI, (lat * 180) / Math.PI], zoom, pitch: 55, bearing: course - 70, padding: padding(), duration: 1800, essential: true })
  }

  function follow() {
    if (!active) return
    raf = requestAnimationFrame(follow)
    if (full) return
    const f = getFrame()
    if (!f) return
    frameNow = f
    const now = performance.now()
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
    last = now
    const ease = (rate: number) => 1 - Math.exp(-rate * dt) // same speed at any frame rate
    const t = Math.min(1, (now - fly.at) / FLY_MS)
    const e = t * t * (3 - 2 * t)
    boost += (LEVELS[level].boost - boost) * ease(4.5)
    shipPx += (LEVELS[level].px - shipPx) * ease(4.5)
    planeShown += (planeScale - planeShown) * ease(9)
    cam.zoom = fly.zoom + (Math.min(16, lockZoom(cam.alt, f.lat) + boost) - fly.zoom) * e - fly.dip * Math.sin(Math.PI * t)
    cam.pitch = t < 1 ? fly.pitch + (tilt - fly.pitch) * e : cam.pitch + (tilt - cam.pitch) * ease(14)
    cam.alt += (f.altFt * 0.3048 - cam.alt) * ease(5) // smoothly follow live altitude changes
    const turnBy = ((((f.headingDeg - cam.heading) % 360) + 540) % 360) - 180
    cam.heading += clamp(turnBy * ease(2.2), -8 * dt, 8 * dt) // smooth, brisk turn without snapping
    const airborne = f.altFt > 0 && f.gsKt > 60
    if (f.headingDeg !== att.heading) {
      const change = ((((f.headingDeg - att.heading) % 360) + 540) % 360) - 180
      const rate = clamp(change / Math.max(1, (now - att.at) / 1000), -3, 3) // degrees per second
      att.rate = Math.abs(change) < 2 ? 0 : rate
      att.heading = f.headingDeg
      att.at = now
    } else if (now - att.at > 15000) att.rate = 0 // steady heading: wings level
    const speed = f.gsKt * 0.514444
    const pitch = airborne ? clamp(Math.atan2(f.vrFpm * 0.00508, speed), -0.26, 0.26) : 0
    const bank = airborne ? clamp(Math.atan((speed * att.rate * Math.PI) / 180 / 9.81), -0.52, 0.52) : 0
    att.pitch += (pitch - att.pitch) * ease(1)
    att.bank += (bank - att.bank) * ease(1)
    // shrink the offset as we zoom in, so the aircraft never slides off screen
    const off = (1 - e) * Math.min(1, 2 ** (fly.zoom - cam.zoom))
    if (!flat && cam.zoom >= 6) {
      // the flat projection allows a camera up in the air; this close it looks the same as the globe
      flat = true
      map.setProjection({ type: 'mercator' })
    }
    if (flat && map.getCenterClampedToGround()) map.setCenterClampedToGround(false)
    // a low aircraft leaves less room underneath: keep the camera above the ground
    const metresPerPx = (40075016 * Math.cos((f.lat * Math.PI) / 180)) / (512 * 2 ** cam.zoom)
    const reach = 1.5 * map.getContainer().clientHeight * metresPerPx // camera to aircraft, metres
    const lowest = (Math.acos(-clamp((cam.alt - 150) / reach, 0, 1)) * 180) / Math.PI
    if (t === 1) {
      tilt = Math.min(tilt, lowest)
      cam.pitch = Math.min(cam.pitch, lowest)
    }
    map.jumpTo({
      center: [f.lon + fly.dLon * off, f.lat + fly.dLat * off],
      elevation: flat ? cam.alt * e : 0,
      zoom: cam.zoom,
      pitch: cam.pitch + storm.shake.pitch * 14,
      bearing: cam.heading + look + fly.bearing * (1 - e) + storm.shake.yaw * 25,
      padding: padding(),
    })
  }

  function release() {
    active = false
    frameNow = null
    cancelAnimationFrame(raf)
    pointers.clear()
    legend.remove()
    views.remove()
    storm.hide()
    gestures(true)
  }

  let before: { projection: ReturnType<MapLibreMap['getProjection']>; pixelRatio: number } | undefined
  let savedSky: ReturnType<MapLibreMap['getSky']> | undefined
  const restoreSky = () => {
    if (savedSky) map.setSky(savedSky)
    savedSky = undefined
  }

  /** Back to the ordinary globe. */
  function restore() {
    restoreSky()
    map.setMaxZoom(maxZoom)
    map.setProjection(before?.projection ?? { type: 'globe' })
    map.setCenterClampedToGround(true)
    map.setMaxPitch(85)
    if (terrain) map.setTerrain(terrain)
    map.setPixelRatio(before?.pixelRatio ?? sharp)
    before = undefined
  }

  return {
    start() {
      const f = getFrame()
      if (!f) return
      if (!map.getLayer(LAYER)) map.addLayer(layer)
      before ??= { projection: map.getProjection(), pixelRatio: map.getPixelRatio() }
      release()
      active = true
      planeScale = planeShown = 1
      showScale()
      full = true // so that chase() takes the aircraft's height as it is
      built = tailKey = ''
      map.getContainer().append(legend, views)
      chase()
      raf = requestAnimationFrame(follow)
    },
    stop() {
      if (!active) return
      release()
      if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
      restore()
      map.easeTo({ zoom: Math.min(map.getZoom(), 7), pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 900 })
    },
    /** True when the last press was a look-around drag, so it is not treated as a click. */
    consumeDrag() {
      const was = active && !full && dragged > 5
      dragged = 0
      return was
    },
    get isActive() {
      return active
    },
    destroy() {
      destroyed = true
      if (active && map.style) {
        restore() // switching to trains mid-chase must not leave the map in chase mode
        map.jumpTo({ zoom: Math.min(map.getZoom(), 7), pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } })
      }
      release()
      box.removeEventListener('pointerdown', down)
      box.removeEventListener('wheel', wheel)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
      storm.dispose()
      scene.traverse((o) => {
        if (usingCustomModel && o === plane) return
        if (usingCustomModel && plane.getObjectById(o.id)) return
        ;(o as THREE.Mesh).geometry?.dispose()
      })
      for (const m of [...materials, white, foot.material, ribbon, coreMat, sheet, earth.material]) (m as THREE.Material).dispose()
    },
  }
}
