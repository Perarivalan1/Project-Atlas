// Immersive 3D view for the selected aircraft: a hologram of the aircraft in the middle of the screen,
// its real flight path as a coloured ribbon, glowing sky layers at fixed altitudes, and the other
// aircraft around it. Drag to look around, scroll to zoom. Needs the "three" package; it is loaded
// only when the view is opened, so it does not slow down the first page load.
import type * as THREE from 'three'

export interface ImmersiveFrame {
  hex: string
  title: string
  subtitle: string
  lat: number
  lon: number
  altFt: number
  headingDeg: number
  vrFpm: number
  gsKt: number
  /** top-down outline of the aircraft in a 64 x 64 box (SVG path, nose up) */
  silhouette: string
  /** changes whenever `trail` has a new content */
  trailKey: string
  /** the path flown so far: [lon, lat, altitude ft] */
  trail: Array<[number, number, number]>
  origin?: { code: string; lat: number; lon: number }
  destination?: { code: string; lat: number; lon: number }
  remainingNm?: number
  /** other aircraft nearby: [lon, lat, altitude ft] */
  traffic: Array<[number, number, number]>
}

export interface Immersive {
  open(): void
  close(): void
  readonly isOpen: boolean
  destroy(): void
}

type Three = typeof THREE

const RAD = Math.PI / 180
const FT_PER_NM = 6076.12
const LEVELS = [10000, 20000, 30000, 40000]
const EXAGGERATION = [4, 10, 20]

// Same colours as the trail on the map: low = orange, then yellow, green, cyan, blue, purple
const ALT_COLORS: Array<[number, string]> = [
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

function altRgb(ft: number): [number, number, number] {
  const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]
  if (ft <= ALT_COLORS[0][0]) return hex(ALT_COLORS[0][1])
  for (let i = 1; i < ALT_COLORS.length; i++) {
    if (ft <= ALT_COLORS[i][0]) {
      const [a, ca] = ALT_COLORS[i - 1]
      const [b, cb] = ALT_COLORS[i]
      const k = (ft - a) / (b - a)
      const x = hex(ca)
      const y = hex(cb)
      return [x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k]
    }
  }
  return hex(ALT_COLORS[ALT_COLORS.length - 1][1])
}
const altCss = (ft: number) => {
  const [r, g, b] = altRgb(ft)
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`
}

const CSS = `
.aim{position:absolute;inset:0;z-index:12;overflow:hidden;background:radial-gradient(ellipse at 50% 45%,#0a1a28,#03070c);color:#e4f4fa;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;touch-action:none;user-select:none;animation:aim-in .35s ease-out}
.aim[hidden]{display:none}
@keyframes aim-in{from{opacity:0}to{opacity:1}}
.aim canvas{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab}
.aim canvas:active{cursor:grabbing}
.aim-hud{position:absolute;left:18px;top:16px;pointer-events:none;text-shadow:0 0 8px rgba(0,10,20,.9)}
.aim-title{font-size:22px;font-weight:700;letter-spacing:-.01em}
.aim-sub{margin-top:1px;font-size:12px;color:#8fb2c4}
.aim-stats{display:grid;grid-template-columns:repeat(2,auto);gap:6px 22px;margin-top:14px}
.aim-stat span{display:block;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#6f93a6}
.aim-stat b{font:600 16px ui-monospace,"SF Mono","JetBrains Mono",Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;color:#bff6ff}
.aim-close{position:absolute;right:16px;top:14px;height:32px;padding:0 14px 0 12px;border:1px solid rgba(127,227,245,.4);border-radius:99px;background:rgba(6,18,28,.7);color:#bff6ff;font:600 12px system-ui,sans-serif;cursor:pointer;transition:background .15s}
.aim-close:hover{background:rgba(12,34,48,.95)}
.aim-bar{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);display:flex;flex-wrap:wrap;justify-content:center;gap:6px;max-width:calc(100% - 24px)}
.aim-chip{border:1px solid rgba(127,227,245,.28);border-radius:99px;padding:7px 13px;background:rgba(6,18,28,.7);color:#a9dbe8;font:600 12px system-ui,sans-serif;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.aim-chip:hover{background:rgba(12,34,48,.95);color:#fff}
.aim-chip.on{background:rgba(127,227,245,.18);border-color:rgba(127,227,245,.8);color:#fff}
.aim-hint{position:absolute;left:50%;bottom:64px;transform:translateX(-50%);font-size:11px;color:#5f8294;pointer-events:none;white-space:nowrap}
.aim-legend{position:absolute;right:18px;bottom:68px;width:12px;height:150px;border-radius:6px;border:1px solid rgba(255,255,255,.15);pointer-events:none}
.aim-legend-l{position:absolute;right:36px;font:10px ui-monospace,Menlo,Consolas,monospace;color:#7ba0b3;pointer-events:none}
.aim-msg[hidden]{display:none}
.aim-msg{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;color:#8fb2c4}
@media(max-width:600px){.aim-hint{display:none}.aim-title{font-size:18px}.aim-legend,.aim-legend-l{display:none}}
`

const HOLO_VERT = `
varying vec3 vNormal; varying vec3 vView; varying float vY;
void main(){
  vec4 mv = modelViewMatrix * vec4(position,1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = -mv.xyz;
  vY = (modelMatrix * vec4(position,1.0)).y;
  gl_Position = projectionMatrix * mv;
}`
const HOLO_FRAG = `
uniform float uTime; uniform vec3 uColor;
varying vec3 vNormal; varying vec3 vView; varying float vY;
void main(){
  float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.0);
  float scan = 0.5 + 0.5 * sin(vY * 14.0 - uTime * 2.6);
  float flick = 0.94 + 0.06 * sin(uTime * 37.0);
  float a = (0.10 + fres * 0.65 + scan * 0.14) * flick;
  gl_FragColor = vec4(uColor * (0.7 + fres * 0.8), a);
}`

/** Parses the absolute M/L/C/Z path used for the aircraft icons into a THREE.Shape (nose up = +v). */
function shapeFromPath(T: Three, d: string): THREE.Shape {
  const shape = new T.Shape()
  const tokens = d.match(/[MLCZ]|-?\d*\.?\d+/g) ?? []
  let i = 0
  let cmd = ''
  const n = () => Number(tokens[i++])
  const X = (v: number) => v - 32
  const Y = (v: number) => 32 - v
  while (i < tokens.length) {
    if (/[MLCZ]/.test(tokens[i])) cmd = tokens[i++]
    if (cmd === 'M') shape.moveTo(X(n()), Y(n()))
    else if (cmd === 'L') shape.lineTo(X(n()), Y(n()))
    else if (cmd === 'C') shape.bezierCurveTo(X(n()), Y(n()), X(n()), Y(n()), X(n()), Y(n()))
    else if (cmd === 'Z') cmd = ''
    else i++
  }
  return shape
}

function textSprite(T: Three, text: string, color: string, size = 56): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 96
  const sprite = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(canvas), transparent: true, depthWrite: false, depthTest: false, fog: false }))
  sprite.userData = { canvas, color, size, text: '' }
  setSpriteText(sprite, text)
  sprite.scale.set(size / 5.2, size / 5.2 / 5.333, 1)
  sprite.renderOrder = 10
  return sprite
}

function setSpriteText(s: THREE.Sprite, text: string) {
  const data = s.userData as { canvas: HTMLCanvasElement; color: string; text: string }
  if (data.text === text) return
  data.text = text
  const c = data.canvas.getContext('2d')!
  c.clearRect(0, 0, 512, 96)
  c.font = '600 44px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.lineWidth = 8
  c.strokeStyle = 'rgba(2,8,14,.9)'
  c.strokeText(text, 256, 50)
  c.fillStyle = data.color
  c.fillText(text, 256, 50)
  const map = (s.material as THREE.SpriteMaterial).map
  if (map) map.needsUpdate = true
}

function radialTexture(T: Three): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128)
  grad.addColorStop(0, 'rgba(255,255,255,0.9)')
  grad.addColorStop(0.55, 'rgba(255,255,255,0.35)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 256, 256)
  return new T.CanvasTexture(c)
}

export function createImmersive(container: HTMLElement, getFrame: () => ImmersiveFrame | null, onClose: () => void): Immersive {
  let open = false
  let destroyed = false
  let ready: Promise<void> | undefined
  let raf = 0
  let state: ReturnType<typeof setup> | undefined

  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)

  const root = document.createElement('div')
  root.className = 'aim'
  root.hidden = true
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', '3D view of the selected aircraft')
  const msg = document.createElement('div')
  msg.className = 'aim-msg'
  msg.textContent = 'Loading 3D view…'
  const hud = document.createElement('div')
  hud.className = 'aim-hud'
  const title = document.createElement('div')
  title.className = 'aim-title'
  const sub = document.createElement('div')
  sub.className = 'aim-sub'
  const stats = document.createElement('div')
  stats.className = 'aim-stats'
  const statEls: Record<string, HTMLElement> = {}
  for (const k of ['Altitude', 'Level', 'Speed', 'Heading', 'Climb', 'To go']) {
    const box = document.createElement('div')
    box.className = 'aim-stat'
    const l = document.createElement('span')
    l.textContent = k
    const v = document.createElement('b')
    v.textContent = '–'
    box.append(l, v)
    stats.append(box)
    statEls[k] = v
  }
  hud.append(title, sub, stats)
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'aim-close'
  closeBtn.textContent = '✕  Back to map'
  closeBtn.addEventListener('click', () => onClose())
  const bar = document.createElement('div')
  bar.className = 'aim-bar'
  const hint = document.createElement('div')
  hint.className = 'aim-hint'
  hint.textContent = 'Drag to look around · scroll or pinch to zoom'
  const legend = document.createElement('div')
  legend.className = 'aim-legend'
  legend.style.background = `linear-gradient(to top, ${[0, 2500, 8000, 20000, 30000, 40000].map((f) => altCss(f)).join(',')})`
  const legendTop = document.createElement('div')
  legendTop.className = 'aim-legend-l'
  legendTop.style.cssText = 'right:36px;bottom:208px'
  legendTop.textContent = '40,000 ft'
  const legendBottom = document.createElement('div')
  legendBottom.className = 'aim-legend-l'
  legendBottom.style.cssText = 'right:36px;bottom:66px'
  legendBottom.textContent = 'ground'
  root.append(msg, hud, closeBtn, hint, bar, legend, legendTop, legendBottom)
  container.append(root)

  function setup(T: Three) {
    const canvas = document.createElement('canvas')
    root.prepend(canvas)
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(0x000000, 0)
    const scene = new T.Scene()
    scene.fog = new T.FogExp2(0x050b12, 0.0016)
    const camera = new T.PerspectiveCamera(50, 1, 0.2, 6000)

    // ---- view state ----
    let vex = EXAGGERATION[1]
    let mode: 'orbit' | 'chase' | 'side' | 'top' | 'free' | 'whole' = 'chase'
    const v = { yaw: 0, pitch: 0.22, dist: 22, tYaw: 0, tPitch: 0.22, tDist: 22 }
    let origin: { lat: number; lon: number } | undefined
    let hexNow = ''

    const local = (lon: number, lat: number, altFt: number, out: THREE.Vector3) => {
      const o = origin!
      const dLon = ((lon - o.lon + 540) % 360) - 180
      return out.set(dLon * Math.cos(o.lat * RAD) * 60, (altFt / FT_PER_NM) * vex, -(lat - o.lat) * 60)
    }

    // ---- ground grid and sky layers (they follow the aircraft sideways, so they look endless) ----
    const grid = new T.GridHelper(2400, 120, 0x2a5f78, 0x14303f)
    const gm = grid.material as THREE.Material
    gm.transparent = true
    gm.opacity = 0.55
    gm.depthWrite = false
    scene.add(grid)

    const discTex = radialTexture(T)
    const layers = LEVELS.map((ft) => {
      const color = new T.Color(altCss(ft))
      const group = new T.Group()
      const disc = new T.Mesh(
        new T.CircleGeometry(420, 64).rotateX(-Math.PI / 2),
        new T.MeshBasicMaterial({ color, map: discTex, transparent: true, opacity: 0.16, depthWrite: false, side: T.DoubleSide, fog: false }),
      )
      group.add(disc)
      for (const r of [60, 140, 260, 400]) {
        const pts: THREE.Vector3[] = []
        for (let i = 0; i <= 96; i++) pts.push(new T.Vector3(Math.cos((i / 96) * Math.PI * 2) * r, 0, Math.sin((i / 96) * Math.PI * 2) * r))
        const ring = new T.Line(new T.BufferGeometry().setFromPoints(pts), new T.LineBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false }))
        group.add(ring)
      }
      const label = textSprite(T, `FL${ft / 100} · ${ft.toLocaleString()} ft`, altCss(ft), 62)
      label.position.set(46, 1.4, 0)
      group.add(label)
      scene.add(group)
      return { ft, group, disc, label }
    })

    // ---- the hologram aircraft ----
    const holoMat = new T.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColor: { value: new T.Color(0x5be7ff) } },
      vertexShader: HOLO_VERT,
      fragmentShader: HOLO_FRAG,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      side: T.DoubleSide,
    })
    const plane = new T.Group() // position: the aircraft; rotation: heading and pitch
    plane.rotation.order = 'YXZ'
    scene.add(plane)
    let model: THREE.Group | undefined
    let modelPath = ''
    function buildModel(path: string) {
      if (model) {
        plane.remove(model)
        model.traverse((o) => {
          const m = o as THREE.Mesh
          m.geometry?.dispose()
        })
      }
      modelPath = path
      model = new T.Group()
      const parts: THREE.BufferGeometry[] = []
      // wings and body outline from the same silhouette as the map icon, with some thickness
      const body = new T.ExtrudeGeometry(shapeFromPath(T, path), { depth: 2.2, bevelEnabled: true, bevelThickness: 0.8, bevelSize: 0.6, bevelSegments: 1, curveSegments: 8 })
      body.translate(0, 0, -1.1)
      body.rotateX(-Math.PI / 2) // outline lies flat, nose towards -z (north)
      parts.push(body)
      // rounded fuselage
      const fus = new T.CapsuleGeometry(3.1, 38, 4, 12)
      fus.rotateX(Math.PI / 2)
      fus.translate(0, 0, -1)
      parts.push(fus)
      // tail fin
      const fin = new T.Shape()
      fin.moveTo(0, 0)
      fin.lineTo(8, 0)
      fin.lineTo(2.5, 11)
      fin.lineTo(0, 11)
      fin.closePath()
      const finGeo = new T.ExtrudeGeometry(fin, { depth: 0.9, bevelEnabled: false })
      finGeo.translate(0, 0, -0.45)
      finGeo.rotateY(-Math.PI / 2)
      finGeo.translate(0, 2.4, 25)
      parts.push(finGeo)
      for (const g of parts) {
        model.add(new T.Mesh(g, holoMat))
        model.add(new T.LineSegments(new T.EdgesGeometry(g, 28), new T.LineBasicMaterial({ color: 0x9ff3ff, transparent: true, opacity: 0.5, depthWrite: false })))
      }
      model.scale.setScalar(0.15)
      plane.add(model)
    }

    // altitude beam from the aircraft to the ground, with a ring under it
    const beamGeo = new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(0, -1, 0)])
    const beam = new T.Line(beamGeo, new T.LineBasicMaterial({ color: 0x7fe3f5, transparent: true, opacity: 0.55, depthWrite: false }))
    scene.add(beam)
    const ring = new T.Mesh(
      new T.RingGeometry(1.6, 1.85, 48).rotateX(-Math.PI / 2),
      new T.MeshBasicMaterial({ color: 0x7fe3f5, transparent: true, opacity: 0.7, depthWrite: false, side: T.DoubleSide }),
    )
    scene.add(ring)
    const altLabel = textSprite(T, '', '#bff6ff', 34)
    scene.add(altLabel)

    // ---- the path flown ----
    let pathKey = ''
    let pathObjs: THREE.Object3D[] = []
    let pathPts: THREE.Vector3[] = []
    let lastAlt = 0
    const head = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]), new T.LineBasicMaterial({ color: 0xffffff }))
    scene.add(head)

    function clearPath() {
      for (const o of pathObjs) {
        scene.remove(o)
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        ;(m.material as THREE.Material | undefined)?.dispose()
      }
      pathObjs = []
      pathPts = []
    }

    function buildPath(trail: ImmersiveFrame['trail']) {
      clearPath()
      if (trail.length < 2) return
      const step = Math.max(1, Math.ceil(trail.length / 700))
      const pts: THREE.Vector3[] = []
      const alts: number[] = []
      trail.forEach((p, i) => {
        if (i % step && i !== trail.length - 1) return
        const q = local(p[0], p[1], p[2], new T.Vector3())
        if (pts.length && q.distanceToSquared(pts[pts.length - 1]) < 1e-6) return
        pts.push(q)
        alts.push(p[2])
      })
      if (pts.length < 2) return
      pathPts = pts
      lastAlt = alts[alts.length - 1]
      // cumulative distance, to colour by altitude along the tube
      const cum = [0]
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]))
      const total = cum[cum.length - 1] || 1
      const altAt = (u: number) => {
        const d = u * total
        let lo = 0
        let hi = cum.length - 1
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1
          if (cum[mid] <= d) lo = mid
          else hi = mid
        }
        const k = cum[hi] === cum[lo] ? 0 : (d - cum[lo]) / (cum[hi] - cum[lo])
        return alts[lo] + (alts[hi] - alts[lo]) * k
      }
      // tube
      const curve = new T.CatmullRomCurve3(pts, false, 'centripetal')
      const segs = Math.min(1600, Math.max(8, pts.length * 2))
      const tube = new T.TubeGeometry(curve, segs, 0.2, 5, false)
      const colors = new Float32Array(tube.attributes.position.count * 3)
      const per = 6
      for (let i = 0; i <= segs; i++) {
        const [r, g, b] = altRgb(altAt(i / segs))
        for (let j = 0; j < per; j++) colors.set([r, g, b], (i * per + j) * 3)
      }
      tube.setAttribute('color', new T.BufferAttribute(colors, 3))
      const tubeMesh = new T.Mesh(tube, new T.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.96 }))
      scene.add(tubeMesh)
      // curtain: a see-through sheet from the path down to the ground, so the height is easy to read
      const pos = new Float32Array(pts.length * 2 * 3)
      const col = new Float32Array(pts.length * 2 * 4)
      pts.forEach((p, i) => {
        pos.set([p.x, p.y, p.z, p.x, 0, p.z], i * 6)
        const [r, g, b] = altRgb(alts[i])
        col.set([r, g, b, 0.17, r, g, b, 0.015], i * 8)
      })
      const idx: number[] = []
      for (let i = 0; i < pts.length - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
      const cg = new T.BufferGeometry()
      cg.setAttribute('position', new T.BufferAttribute(pos, 3))
      cg.setAttribute('color', new T.BufferAttribute(col, 4))
      cg.setIndex(idx)
      const curtain = new T.Mesh(cg, new T.MeshBasicMaterial({ vertexColors: true, transparent: true, side: T.DoubleSide, depthWrite: false }))
      scene.add(curtain)
      // shadow of the path on the ground
      const shadow = new T.Line(
        new T.BufferGeometry().setFromPoints(pts.map((p) => new T.Vector3(p.x, 0.02, p.z))),
        new T.LineBasicMaterial({ color: 0x88b6c8, transparent: true, opacity: 0.35 }),
      )
      scene.add(shadow)
      pathObjs = [tubeMesh, curtain, shadow]
    }

    // ---- nearby aircraft as small glowing points ----
    const MAX_TRAFFIC = 400
    const tPos = new Float32Array(MAX_TRAFFIC * 3)
    const tCol = new Float32Array(MAX_TRAFFIC * 3)
    const dotTex = (() => {
      const c = document.createElement('canvas')
      c.width = c.height = 32
      const g = c.getContext('2d')!
      const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16)
      grad.addColorStop(0, 'rgba(255,255,255,1)')
      grad.addColorStop(0.45, 'rgba(255,255,255,0.8)')
      grad.addColorStop(1, 'rgba(255,255,255,0)')
      g.fillStyle = grad
      g.fillRect(0, 0, 32, 32)
      return new T.CanvasTexture(c)
    })()
    const tGeo = new T.BufferGeometry()
    tGeo.setAttribute('position', new T.BufferAttribute(tPos, 3))
    tGeo.setAttribute('color', new T.BufferAttribute(tCol, 3))
    tGeo.setDrawRange(0, 0)
    const traffic = new T.Points(tGeo, new T.PointsMaterial({ size: 1.3, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, map: dotTex, alphaTest: 0.05 }))
    traffic.frustumCulled = false
    scene.add(traffic)

    // ---- airports on the route ----
    const pins = new Map<string, THREE.Group>()
    function pin(key: string, code: string, lat: number, lon: number) {
      let g = pins.get(key)
      if (!g || g.userData.code !== code) {
        if (g) scene.remove(g)
        g = new T.Group()
        g.userData = { code }
        g.add(new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(0, 9, 0)]), new T.LineBasicMaterial({ color: 0xbff6ff, transparent: true, opacity: 0.8 })))
        g.add(new T.Mesh(new T.RingGeometry(2.2, 2.6, 40).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: 0xbff6ff, transparent: true, opacity: 0.8, side: T.DoubleSide })))
        const label = textSprite(T, code, '#e9fbff', 38)
        label.position.set(0, 11, 0)
        g.add(label)
        scene.add(g)
        pins.set(key, g)
      }
      local(lon, lat, 0, g.position)
      g.visible = g.position.length() < 3500
    }

    // ---- camera control ----
    const pointers = new Map<number, { x: number; y: number }>()
    let pinch = 0
    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId)
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      pinch = 0
    }
    const onMove = (e: PointerEvent) => {
      const p = pointers.get(e.pointerId)
      if (!p) return
      const dx = e.clientX - p.x
      const dy = e.clientY - p.y
      p.x = e.clientX
      p.y = e.clientY
      if (pointers.size === 1) {
        v.tYaw -= dx * 0.006
        v.tPitch = Math.max(0.02, Math.min(1.53, v.tPitch + dy * 0.005))
        v.yaw = v.tYaw
        v.pitch = v.tPitch
        setMode('free')
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()]
        const d = Math.hypot(a.x - b.x, a.y - b.y)
        if (pinch) v.tDist = Math.max(4, Math.min(1200, v.tDist * (pinch / d)))
        pinch = d
      }
    }
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId)
      pinch = 0
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      v.tDist = Math.max(4, Math.min(1200, v.tDist * Math.exp(e.deltaY * 0.0012)))
    }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })

    // ---- buttons ----
    const chips = new Map<string, HTMLButtonElement>()
    const addChip = (id: string, text: string, fn: () => void, toggle = false) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'aim-chip'
      b.textContent = text
      b.addEventListener('click', fn)
      bar.append(b)
      if (!toggle) chips.set(id, b)
      return b
    }
    function setMode(m: typeof mode) {
      mode = m
      for (const [id, b] of chips) b.classList.toggle('on', id === m)
    }
    addChip('chase', 'Chase', () => {
      setMode('chase')
      v.tPitch = 0.3
      v.tDist = 26
    })
    addChip('orbit', 'Orbit', () => {
      setMode('orbit')
      v.tPitch = 0.38
      v.tDist = 30
    })
    addChip('side', 'Side', () => {
      setMode('side')
      v.tPitch = 0.06
      v.tDist = 34
    })
    addChip('top', 'Top', () => {
      setMode('top')
      v.tPitch = 1.5
      v.tDist = 60
    })
    addChip('whole', 'Whole flight', () => {
      setMode('whole')
      let r = 20
      const at = plane.position
      for (const p of pathPts) r = Math.max(r, Math.hypot(p.x - at.x, p.z - at.z), (p.y - at.y) * 1.4)
      v.tPitch = 0.55
      v.tDist = Math.min(1100, r * 1.7)
    })
    const exBtn = addChip(
      'ex',
      `Height ×${vex}`,
      () => {
        vex = EXAGGERATION[(EXAGGERATION.indexOf(vex) + 1) % EXAGGERATION.length]
        exBtn.textContent = `Height ×${vex}`
        pathKey = '' // rebuild the path with the new height scale
      },
      true,
    )
    setMode('chase')

    // ---- per-frame update ----
    const tmp = new T.Vector3()
    let lastHud = 0
    let lastFrame: ImmersiveFrame | null = null
    const clock = new T.Clock()

    function resize() {
      const w = root.clientWidth || 1
      const h = root.clientHeight || 1
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(root)
    resize()

    function frame() {
      const f = getFrame()
      if (!f) {
        lastFrame = null
        msg.textContent = 'This aircraft is no longer in the data'
        msg.hidden = false
        renderer.clear()
        return
      }
      msg.hidden = true
      lastFrame = f
      if (f.hex !== hexNow) {
        // another aircraft: start again around it
        hexNow = f.hex
        origin = undefined
        for (const g of pins.values()) scene.remove(g)
        pins.clear()
      }
      if (!origin) {
        origin = { lat: f.lat, lon: f.lon }
        pathKey = ''
      }
      if (f.silhouette !== modelPath) buildModel(f.silhouette)
      const key = `${f.hex}|${f.trailKey}|${vex}`
      if (key !== pathKey) {
        pathKey = key
        buildPath(f.trail)
      }

      const t = clock.getElapsedTime()
      holoMat.uniforms.uTime.value = t
      const alt = Math.max(0, f.altFt)
      local(f.lon, f.lat, alt, plane.position)
      // smooth nose attitude: heading from the track, pitch from the climb rate
      const speedFtS = Math.max(60, f.gsKt * 1.68781)
      const pitch = Math.max(-0.2, Math.min(0.26, Math.atan2(f.vrFpm / 60, speedFtS)))
      // shortest turn towards the heading
      let dy = (-f.headingDeg * RAD - plane.rotation.y) % (Math.PI * 2)
      if (dy > Math.PI) dy -= Math.PI * 2
      if (dy < -Math.PI) dy += Math.PI * 2
      plane.rotation.y += dy * 0.12
      plane.rotation.x += (pitch - plane.rotation.x) * 0.1
      model && (model.position.y = Math.sin(t * 1.6) * 0.05)

      // beam, ring, label
      const bp = beamGeo.attributes.position as THREE.BufferAttribute
      bp.setXYZ(0, plane.position.x, plane.position.y, plane.position.z)
      bp.setXYZ(1, plane.position.x, 0, plane.position.z)
      bp.needsUpdate = true
      ring.position.set(plane.position.x, 0.03, plane.position.z)
      ring.scale.setScalar(1 + 0.15 * Math.sin(t * 2.2))
      altLabel.position.set(plane.position.x, plane.position.y + 3.4, plane.position.z)
      setSpriteText(altLabel, `${Math.round(alt / 100) * 100 >= 18000 ? `FL${String(Math.round(alt / 100)).padStart(3, '0')}` : `${Math.round(alt / 100) * 100} ft`}`)

      // grid and sky layers follow the aircraft sideways
      grid.position.set(Math.round(plane.position.x / 20) * 20, 0, Math.round(plane.position.z / 20) * 20)
      let nearest = 0
      let best = Infinity
      for (const [i, l] of layers.entries()) {
        const d = Math.abs(l.ft - alt)
        if (d < best) {
          best = d
          nearest = i
        }
      }
      for (const [i, l] of layers.entries()) {
        l.group.position.set(plane.position.x, (l.ft / FT_PER_NM) * vex, plane.position.z)
        ;(l.disc.material as THREE.MeshBasicMaterial).opacity = i === nearest && best < 6000 ? 0.3 : 0.14
      }

      // the live end of the path
      const hp = head.geometry.attributes.position as THREE.BufferAttribute
      const last = pathPts[pathPts.length - 1]
      if (last) hp.setXYZ(0, last.x, last.y, last.z)
      else hp.setXYZ(0, plane.position.x, plane.position.y, plane.position.z)
      hp.setXYZ(1, plane.position.x, plane.position.y, plane.position.z)
      hp.needsUpdate = true
      const hc = altRgb((lastAlt + alt) / 2)
      ;(head.material as THREE.LineBasicMaterial).color.setRGB(hc[0], hc[1], hc[2])

      // other aircraft
      const n = Math.min(MAX_TRAFFIC, f.traffic.length)
      for (let i = 0; i < n; i++) {
        const a = f.traffic[i]
        local(a[0], a[1], Math.max(0, a[2]), tmp)
        tPos.set([tmp.x, tmp.y, tmp.z], i * 3)
        tCol.set(altRgb(a[2]), i * 3)
      }
      tGeo.setDrawRange(0, n)
      tGeo.attributes.position.needsUpdate = true
      tGeo.attributes.color.needsUpdate = true

      // airports
      if (f.origin) pin('o', f.origin.code, f.origin.lat, f.origin.lon)
      if (f.destination) pin('d', f.destination.code, f.destination.lat, f.destination.lon)

      // camera
      const heading = -f.headingDeg * RAD
      if (mode === 'chase') v.tYaw = heading
      else if (mode === 'side') v.tYaw = heading + Math.PI / 2
      else if (mode === 'top') v.tYaw = heading
      else if (mode === 'orbit') v.tYaw += 0.0035
      if (mode !== 'free') {
        let d = (v.tYaw - v.yaw) % (Math.PI * 2)
        if (d > Math.PI) d -= Math.PI * 2
        if (d < -Math.PI) d += Math.PI * 2
        v.yaw += d * 0.08
        v.pitch += (v.tPitch - v.pitch) * 0.08
      }
      v.dist += (v.tDist - v.dist) * 0.1
      const cp = Math.cos(v.pitch)
      camera.position.set(plane.position.x + v.dist * cp * Math.sin(v.yaw), plane.position.y + v.dist * Math.sin(v.pitch), plane.position.z + v.dist * cp * Math.cos(v.yaw))
      camera.lookAt(plane.position)
      // keep the camera above the ground
      if (camera.position.y < 0.5) camera.position.y = 0.5

      renderer.render(scene, camera)

      // text a few times a second
      const now = performance.now()
      if (now - lastHud > 250) {
        lastHud = now
        title.textContent = f.title
        sub.textContent = f.subtitle
        statEls.Altitude.textContent = `${Math.round(alt).toLocaleString()} ft`
        statEls.Level.textContent = alt >= 18000 ? `FL${String(Math.round(alt / 100)).padStart(3, '0')}` : 'below FL180'
        statEls.Speed.textContent = `${Math.round(f.gsKt)} kt`
        statEls.Heading.textContent = `${String(Math.round(f.headingDeg)).padStart(3, '0')}°`
        statEls.Climb.textContent = `${f.vrFpm > 0 ? '+' : ''}${Math.round(f.vrFpm).toLocaleString()} ft/min`
        statEls['To go'].textContent = f.remainingNm !== undefined ? `${Math.round(f.remainingNm).toLocaleString()} nm` : '–'
      }
    }

    function dispose() {
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('wheel', onWheel)
      clearPath()
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mat = m.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
        else mat?.dispose()
      })
      discTex.dispose()
      dotTex.dispose()
      renderer.dispose()
      canvas.remove()
    }

    return {
      frame,
      dispose,
      reset() {
        origin = undefined
        pathKey = ''
        for (const g of pins.values()) scene.remove(g)
        pins.clear()
        setMode('chase')
        v.tPitch = 0.3
        v.tDist = 26
        v.yaw = v.tYaw = -(lastFrame?.headingDeg ?? 0) * RAD
        v.pitch = 0.3
        v.dist = 40
      },
    }
  }

  function loop() {
    if (!open || destroyed) return
    if (!document.hidden) state?.frame()
    raf = requestAnimationFrame(loop)
  }

  async function ensure() {
    if (state) return
    ready ??= import('three')
      .then((T) => {
        if (!destroyed) state = setup(T)
      })
      .catch(() => {
        msg.textContent = 'The 3D view needs the "three" package. Run: npm install three'
        msg.hidden = false
      })
    await ready
  }

  return {
    get isOpen() {
      return open
    },
    open() {
      if (open || destroyed) return
      open = true
      root.hidden = false
      msg.textContent = 'Loading 3D view…'
      msg.hidden = false
      void ensure().then(() => {
        if (!open || !state) return
        msg.hidden = true
        state.reset()
        loop()
      })
    },
    close() {
      if (!open) return
      open = false
      root.hidden = true
      cancelAnimationFrame(raf)
    },
    destroy() {
      destroyed = true
      open = false
      cancelAnimationFrame(raf)
      state?.dispose()
      root.remove()
      style.remove()
    },
  }
}
