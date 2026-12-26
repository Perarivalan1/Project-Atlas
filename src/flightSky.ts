// 3D flight view: one three.js scene (ground tiles, sky layers, hologram, flown path).
// Distances are in km around the point where the view opened; altitude is drawn 8x taller.
import * as THREE from 'three'
import type { Map as MapLibreMap } from 'maplibre-gl'

export interface SkyFrame {
  hex: string
  lat: number
  lon: number
  altFt: number
  headingDeg: number
  silhouette: string
  trailKey: string
  trail: Array<[number, number, number]>
}

const D = Math.PI / 180
const Y = (ft: number) => Math.max(0, ft) * 0.0003048 * 8
const LEVELS = [10000, 20000, 30000, 40000]
const TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile'
const colour = (ft: number) => new THREE.Color().setHSL((0.05 + 0.75 * Math.min(1, Math.max(0, ft) / 40000)) % 1, 1, 0.58)
const CSS = `.sk{position:absolute;inset:0;z-index:9;background:#071426;touch-action:none;cursor:grab;color:#d8efff;font:600 12px system-ui,sans-serif}
.sk[hidden]{display:none}.sk canvas{display:block;width:100%;height:100%}
.sk button{position:absolute;left:16px;top:16px;padding:8px 14px;border-radius:99px;border:1px solid #2a5578;background:#0b2039dd;color:inherit;font:inherit;cursor:pointer}
.sk p{position:absolute;margin:0;pointer-events:none;text-shadow:0 0 5px #000}`

export function createSkyView(map: MapLibreMap, getFrame: () => SkyFrame | null, onExit: () => void) {
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
  const root = document.createElement('div')
  root.className = 'sk'
  root.hidden = true
  const exit = document.createElement('button')
  exit.textContent = 'Back to map'
  exit.onclick = () => onExit()
  const info = document.createElement('p')
  info.style.cssText = 'left:16px;bottom:16px'
  const credit = document.createElement('p')
  credit.style.cssText = 'right:8px;bottom:6px;font-size:10px;opacity:.7'
  credit.textContent = 'Imagery © Esri · altitude drawn 8× taller'
  root.append(exit, info, credit)
  map.getContainer().append(root)

  let active = false
  let gl: THREE.WebGLRenderer | undefined
  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(0x071426, 500, 1400)
  const cam = new THREE.PerspectiveCamera(55, 1, 0.5, 40000)
  const ground = new THREE.Group()
  const sky = new THREE.Group()
  const plane = new THREE.Group()
  const loader = new THREE.TextureLoader()

  for (const ft of LEVELS) {
    const g = new THREE.GridHelper(400, 10, colour(ft), colour(ft))
    g.position.y = Y(ft)
    Object.assign(g.material, { transparent: true, opacity: 0.14, depthWrite: false })
    sky.add(g)
  }

  // hologram airliner, nose towards -z (north)
  const fill = new THREE.MeshBasicMaterial({ color: 0x35dfff, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  const wire = new THREE.LineBasicMaterial({ color: 0x8ffaff })
  const part = (geo: THREE.BufferGeometry, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, fill)
    m.position.set(x, y, z)
    m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 15), wire))
    plane.add(m)
  }
  const slab = (pts: number[][]) => new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, z))), { depth: 0.12, bevelEnabled: false }).rotateX(Math.PI / 2)
  part(new THREE.CylinderGeometry(0.45, 0.45, 6, 16).rotateX(Math.PI / 2))
  part(new THREE.ConeGeometry(0.45, 1.4, 16).rotateX(-Math.PI / 2), 0, 0, -3.7)
  part(new THREE.ConeGeometry(0.45, 1.8, 16).rotateX(Math.PI / 2), 0, 0, 3.9)
  part(slab([[0, -1], [4.6, 1.2], [4.6, 1.8], [0, 0.8], [-4.6, 1.8], [-4.6, 1.2]]))
  part(slab([[0, 3], [1.9, 4.4], [1.9, 4.8], [0, 4.2], [-1.9, 4.8], [-1.9, 4.4]]))
  part(slab([[0, 2.8], [2, 4.3], [2, 4.8], [0, 4.4]]).rotateZ(Math.PI / 2), 0, 0.2, 0)
  for (const x of [-1.7, 1.7]) part(new THREE.CylinderGeometry(0.27, 0.22, 1.2, 12).rotateX(Math.PI / 2), x, -0.4, 0)

  const lineMat = new THREE.LineBasicMaterial({ vertexColors: true, fog: false })
  const path = new THREE.Line(new THREE.BufferGeometry(), lineMat)
  const tail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ fog: false }))
  path.frustumCulled = tail.frustumCulled = false
  tail.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
  scene.add(ground, sky, plane, path, tail)

  let lat0 = 0
  let lon0 = 0
  let hex = ''
  let key = ''
  let yaw = 0
  let pitch = 0.45
  let dist = 40
  let wantDist = 40
  let heading = 0
  let raf = 0
  let last = 0
  const xz = (lat: number, lon: number): [number, number] => [(((lon - lon0 + 540) % 360) - 180) * 111.32 * Math.cos(lat0 * D), -(lat - lat0) * 110.57]
  const end = new THREE.Vector3()

  function drawGround() {
    for (const c of [...ground.children] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[]) {
      c.geometry.dispose()
      c.material.map?.dispose()
      c.material.dispose()
      ground.remove(c)
    }
    const z = 8
    const n = 2 ** z
    const cx = Math.floor(((lon0 + 180) / 360) * n)
    const cy = Math.floor(((1 - Math.asinh(Math.tan(lat0 * D)) / Math.PI) / 2) * n)
    const lonOf = (x: number) => (x / n) * 360 - 180
    const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / D
    for (let x = cx - 3; x <= cx + 3; x++)
      for (let y = Math.max(0, cy - 3); y <= Math.min(n - 1, cy + 3); y++) {
        const a = xz(latOf(y), lonOf(x))
        const b = xz(latOf(y + 1), lonOf(x + 1))
        const m = new THREE.Mesh(new THREE.PlaneGeometry(b[0] - a[0], b[1] - a[1]), new THREE.MeshBasicMaterial({ color: 0x123455 }))
        m.rotation.x = -Math.PI / 2
        m.position.set((a[0] + b[0]) / 2, -0.2, (a[1] + b[1]) / 2)
        ground.add(m)
        loader.load(`${TILES}/${z}/${y}/${(x + n) % n}`, (t) => {
          t.colorSpace = THREE.SRGBColorSpace
          m.material.map = t
          m.material.color.set(0x8aa4bd)
          m.material.needsUpdate = true
        })
      }
  }

  function drawPath(trail: SkyFrame['trail']) {
    const pos: number[] = []
    const col: number[] = []
    for (const [lon, lat, alt] of trail) {
      const [x, z] = xz(lat, lon)
      pos.push(x, Y(alt), z)
      const c = colour(alt)
      col.push(c.r, c.g, c.b)
    }
    path.geometry.dispose()
    path.geometry = new THREE.BufferGeometry()
    path.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    path.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    if (pos.length) end.fromArray(pos, pos.length - 3)
  }

  function frame(t: number) {
    if (!active || !gl) return
    raf = requestAnimationFrame(frame)
    const f = getFrame()
    if (!f) return
    const dt = Math.min(0.1, (t - last) / 1000)
    last = t
    const ease = 1 - Math.exp(-dt * 5) // same smoothness at any frame rate
    const fresh = f.hex !== hex
    if (fresh) {
      hex = f.hex
      lat0 = f.lat
      lon0 = f.lon
      key = ''
      heading = -f.headingDeg * D
      yaw = heading + 0.5
      drawGround()
    }
    const [x, z] = xz(f.lat, f.lon)
    const to = new THREE.Vector3(x, Y(f.altFt), z)
    if (fresh) plane.position.copy(to)
    else plane.position.lerp(to, ease)
    const turn = -f.headingDeg * D - heading
    heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * ease
    plane.rotation.y = heading
    sky.position.set(plane.position.x, 0, plane.position.z)
    if (key !== f.trailKey) {
      key = f.trailKey
      drawPath(f.trail)
    }
    tail.visible = f.trail.length > 0
    const p = tail.geometry.attributes.position as THREE.BufferAttribute
    p.setXYZ(0, end.x, end.y, end.z)
    p.setXYZ(1, plane.position.x, plane.position.y, plane.position.z)
    p.needsUpdate = true
    ;(tail.material as THREE.LineBasicMaterial).color.copy(colour(f.altFt))

    const w = root.clientWidth
    const h = root.clientHeight
    const size = gl.getSize(new THREE.Vector2())
    if (size.x !== w || size.y !== h) {
      gl.setSize(w, h, false)
      cam.aspect = w / h
      cam.updateProjectionMatrix()
    }
    dist += (wantDist - dist) * ease
    cam.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(dist).add(plane.position)
    cam.lookAt(plane.position)
    gl.render(scene, cam)
    const text = `${Math.round(f.altFt).toLocaleString()} ft · ${Math.round(f.headingDeg)}° · ${f.trail.length > 1 ? 'recorded path' : 'no path recorded yet'}`
    if (info.textContent !== text) info.textContent = text
  }

  const touches = new Map<number, [number, number]>()
  const zoom = (k: number) => (wantDist = Math.max(12, Math.min(3000, wantDist * k)))
  root.onpointerdown = (e) => {
    if (e.target === exit) return
    root.setPointerCapture(e.pointerId)
    touches.set(e.pointerId, [e.clientX, e.clientY])
  }
  root.onpointermove = (e) => {
    const o = touches.get(e.pointerId)
    if (!o) return
    const other = [...touches].find(([id]) => id !== e.pointerId)?.[1]
    if (other) zoom(Math.hypot(o[0] - other[0], o[1] - other[1]) / (Math.hypot(e.clientX - other[0], e.clientY - other[1]) || 1))
    else {
      yaw -= (e.clientX - o[0]) * 0.006
      pitch = Math.max(-0.3, Math.min(1.45, pitch + (e.clientY - o[1]) * 0.005))
    }
    touches.set(e.pointerId, [e.clientX, e.clientY])
  }
  root.onpointerup = root.onpointercancel = (e) => void touches.delete(e.pointerId)
  root.onwheel = (e) => {
    e.preventDefault()
    zoom(Math.exp(e.deltaY * 0.001))
  }

  function stop() {
    active = false
    root.hidden = true
    touches.clear()
    cancelAnimationFrame(raf)
  }

  return {
    start() {
      if (active) return
      if (!gl) {
        gl = new THREE.WebGLRenderer({ antialias: true })
        gl.setPixelRatio(Math.min(devicePixelRatio, 1.5))
        gl.setClearColor(0x071426)
        root.prepend(gl.domElement)
      }
      active = true
      hex = ''
      root.hidden = false
      last = performance.now()
      raf = requestAnimationFrame(frame)
    },
    stop,
    get isActive() {
      return active
    },
    consumeDrag: () => false,
    destroy() {
      stop()
      scene.traverse((o) => {
        const m = o as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
        m.geometry?.dispose()
        m.material?.map?.dispose()
        m.material?.dispose()
      })
      gl?.dispose()
      root.remove()
      style.remove()
    },
  }
}
