// 3D hologram of the selected train: every car is placed on the track on its own, so the train bends on curves.
import * as THREE from 'three'
import type { CustomLayerInterface, Map as MapLibreMap } from 'maplibre-gl'
import { acquireRenderer, drawScene, releaseRenderer } from '../core/engine3d'
import { modelMatrix } from '../flights/flightSky'
import { pointAt, type Line, type LngLat } from './sim'

export const HOLO_LAYER = 'atlas-train-hologram'
export type Stock = 'vandebharat' | 'premium' | 'express' | 'emu'

export interface HoloFrame {
  stock: Stock
  line: Line
  /** km along `line` of the front of the train */
  head: number
}

export function stockFor(type: string): Stock {
  if (/vande|namo|tejas/i.test(type)) return 'vandebharat'
  if (/rajdhani|shatabdi|duronto|garib|humsafar|double/i.test(type)) return 'premium'
  if (/memu|demu|suburban|passenger/i.test(type)) return 'emu'
  return 'express'
}

const COLOURS: Record<Stock, [body: number, stripe: number]> = {
  vandebharat: [0xbfefff, 0x3b82f6],
  premium: [0xff8a8a, 0xffd2a6],
  express: [0x6fc8ff, 0xc8ecff],
  emu: [0x7dffc4, 0xd8ffe9],
}
const CARS = 8
const CAR_M = 23
const GAP_M = 1.2
const RAIL_HALF_M = 0.84

const VERT = `
varying vec3 vN; varying vec3 vV; varying vec3 vP;
void main(){
  vec4 mv = modelViewMatrix * vec4(position,1.0);
  vN = normal; vP = position; vV = normalMatrix * normal;
  gl_Position = projectionMatrix * mv;
}`
const FRAG = `
uniform float uTime; uniform vec3 uColor; uniform float uAlpha;
varying vec3 vN; varying vec3 vP;
void main(){
  float rim = pow(1.0 - abs(normalize(vN).y), 2.0);
  float scan = 0.5 + 0.5 * sin(vP.y * 9.0 - uTime * 3.0);
  float sweep = smoothstep(0.97, 1.0, sin(vP.z * 0.16 + uTime * 1.6));
  float a = uAlpha * (0.62 + 0.22 * scan + 0.16 * rim) + sweep * 0.25;
  gl_FragColor = vec4(uColor * (0.75 + 0.35 * rim + 0.25 * scan) + sweep * 0.4, a);
}`

/** A car in metres: x across, y up, nose towards -z. `nose` is the length of the sloped cab, 0 for a coach. */
function buildCar(stock: Stock, nose: number, roofGear: boolean) {
  const group = new THREE.Group()
  const [bodyColour, stripeColour] = COLOURS[stock]
  const uniforms = { uTime: { value: 0 } }
  const holo = (colour: number, alpha: number) =>
    new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      side: THREE.DoubleSide,
      uniforms: { ...uniforms, uColor: { value: new THREE.Color(colour) }, uAlpha: { value: alpha } },
    })
  const body = holo(bodyColour, 0.55)
  const trim = holo(stripeColour, 0.9)
  const glass = new THREE.MeshBasicMaterial({ color: 0x06182a, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  const wire = new THREE.LineBasicMaterial({ color: bodyColour, transparent: true, opacity: 0.85 })
  const add = (geo: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0, edges = false) => {
    const mesh = new THREE.Mesh(geo, material)
    mesh.position.set(x, y, z)
    group.add(mesh)
    if (edges) {
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), wire)
      lines.position.copy(mesh.position)
      group.add(lines)
    }
  }

  // side profile (z, y), extruded across the width; the cab end is sloped
  const L = CAR_M / 2
  const side = new THREE.Shape()
  side.moveTo(-L, 1.15)
  if (nose > 0) {
    side.quadraticCurveTo(-L, 2.15, -L + nose * 0.35, 2.55)
    side.quadraticCurveTo(-L + nose * 0.8, 3.7, -L + nose, 3.9)
  } else side.lineTo(-L, 3.9)
  side.lineTo(L, 3.9)
  side.lineTo(L, 1.15)
  side.closePath()
  const hull = new THREE.ExtrudeGeometry(side, { depth: 2.7, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.22, bevelSegments: 3, curveSegments: 14 })
  hull.translate(0, 0, -1.35)
  hull.rotateY(-Math.PI / 2) // shape x becomes z
  add(hull, body, 0, 0, 0, true)

  const inset = nose > 0 ? nose : 0.8
  const bandLen = CAR_M - inset - 0.8
  const bandZ = (inset - 0.8) / 2
  for (const s of [-1.62, 1.62]) {
    for (let z = -bandLen / 2 + 0.8; z < bandLen / 2 - 0.4; z += 1.55) add(new THREE.BoxGeometry(0.04, 0.75, 1.1), glass, s, 2.85, bandZ + z)
    add(new THREE.BoxGeometry(0.05, 0.28, bandLen), trim, s, 2.15, bandZ)
    for (const z of [-L + inset + 0.6, L - 1.2]) add(new THREE.BoxGeometry(0.06, 2.2, 0.9), glass, s, 2.3, z)
  }
  if (nose > 0) {
    add(new THREE.BoxGeometry(2.5, 1.0, 0.1).rotateX(0.75), glass, 0, 3.15, -L + nose * 0.52)
    for (const s of [-0.9, 0.9]) add(new THREE.SphereGeometry(0.16, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff4c2 }), s, 1.75, -L - 0.12)
  }
  // bogies and wheels
  for (const z of [-L + 3.6, L - 3.6]) {
    add(new THREE.BoxGeometry(2.3, 0.42, 3.6), trim, 0, 0.78, z, true)
    for (const dz of [-1.25, 1.25])
      for (const x of [-RAIL_HALF_M, RAIL_HALF_M]) add(new THREE.CylinderGeometry(0.46, 0.46, 0.14, 16).rotateZ(Math.PI / 2), trim, x, 0.46, z + dz)
  }
  if (roofGear) {
    const pts = [[-1.6, 4.1], [0.4, 4.9], [-0.7, 5.6]].map(([z, y]) => new THREE.Vector3(0, y, z + 3))
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wire))
    add(new THREE.BoxGeometry(2.0, 0.08, 0.3), trim, 0, 5.62, 2.3)
    add(new THREE.BoxGeometry(2.2, 0.3, 6), trim, 0, 4.2, -2, true)
  }
  return { group, uniforms }
}

/** Car kinds front to back for each kind of train. */
function consist(stock: Stock): Array<{ nose: number; gear: boolean; reverse?: boolean }> {
  const coach = { nose: 0, gear: false }
  if (stock === 'vandebharat') return [{ nose: 7, gear: false }, coach, { nose: 0, gear: true }, coach, coach, { nose: 0, gear: true }, coach, { nose: 7, gear: false, reverse: true }]
  if (stock === 'emu') return [{ nose: 1.4, gear: true }, coach, coach, coach, coach, coach, coach, { nose: 1.4, gear: false, reverse: true }]
  return [{ nose: 2.4, gear: true }, coach, coach, coach, coach, coach, coach, coach]
}

export function createTrainHologram(map: MapLibreMap, getFrame: () => HoloFrame | null) {
  const scene = new THREE.Scene()
  const camera = new THREE.Camera()
  let renderer: THREE.WebGLRenderer | undefined
  let stock: Stock | undefined
  let cars: Array<ReturnType<typeof buildCar> & { reverse?: boolean }> = []
  const origin = new THREE.Vector3()

  const railMat = new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.9 })
  const sleeperMat = new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.35 })
  const rails = new THREE.LineSegments(new THREE.BufferGeometry(), railMat)
  const sleepers = new THREE.LineSegments(new THREE.BufferGeometry(), sleeperMat)
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.86, 1, 64).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }),
  )
  ring.matrixAutoUpdate = false
  rails.frustumCulled = sleepers.frustumCulled = ring.frustumCulled = false
  scene.add(rails, sleepers, ring)

  const dispose = (g: THREE.Object3D) =>
    g.traverse((o) => {
      const mesh = o as THREE.Mesh
      mesh.geometry?.dispose()
      ;(mesh.material as THREE.Material | undefined)?.dispose()
    })

  function rebuild(next: Stock) {
    for (const c of cars) {
      scene.remove(c.group)
      dispose(c.group)
    }
    stock = next
    cars = consist(next).map((k) => ({ ...buildCar(next, k.nose, k.gear), reverse: k.reverse }))
    for (const c of cars) {
      c.group.matrixAutoUpdate = false
      scene.add(c.group)
    }
  }

  /** Matrix placing a model (metres, nose -z) at `p` facing `heading`, `k` times life size. */
  const place = (p: LngLat, heading: number, k: number, globe: boolean, alt: number) =>
    new THREE.Matrix4()
      .makeTranslation(-origin.x, -origin.y, -origin.z)
      .multiply(modelMatrix(p[0], p[1], alt, globe))
      .multiply(new THREE.Matrix4().makeRotationY((-heading * Math.PI) / 180))
      .multiply(new THREE.Matrix4().makeScale(k, k, k))

  function updateTrack(f: HoloFrame, k: number, globe: boolean) {
    const lengthM = CARS * (CAR_M + GAP_M) * k
    const from = f.head - (lengthM * 1.6) / 1000
    const to = f.head + (lengthM * 0.8) / 1000
    const step = (1.6 * k) / 1000
    const rail: number[] = []
    const tie: number[] = []
    let prev: [THREE.Vector3, THREE.Vector3] | undefined
    for (let d = from; d <= to; d += step) {
      const { p, heading } = pointAt(f.line, d)
      const m = place(p, heading, k, globe, 0.3)
      const at = (x: number) => new THREE.Vector3(x, 0, 0).applyMatrix4(m)
      const now: [THREE.Vector3, THREE.Vector3] = [at(-RAIL_HALF_M), at(RAIL_HALF_M)]
      if (prev) for (let s = 0; s < 2; s++) rail.push(...prev[s].toArray(), ...now[s].toArray())
      tie.push(...at(-1.45).toArray(), ...at(1.45).toArray())
      prev = now
    }
    for (const [obj, values] of [[rails, rail], [sleepers, tie]] as const) {
      obj.geometry.dispose()
      obj.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(values, 3))
    }
  }

  const layer: CustomLayerInterface = {
    id: HOLO_LAYER,
    type: 'custom',
    renderingMode: '3d',
    onAdd(_, gl) {
      renderer = acquireRenderer(map, gl)
    },
    onRemove() {
      renderer = undefined
      releaseRenderer(map)
    },
    render(_, args) {
      const f = getFrame()
      if (!f || !renderer) return
      if (f.stock !== stock) rebuild(f.stock)
      const globe = args.defaultProjectionData.projectionTransition > 0.5
      const head = pointAt(f.line, f.head)
      // life size when close; further out it is enlarged so a car stays about 40 px long
      const mpp = (40075016 * Math.cos((head.p[1] * Math.PI) / 180)) / (512 * 2 ** map.getZoom())
      const k = Math.max(1, (mpp * 46) / CAR_M)
      origin.setFromMatrixPosition(modelMatrix(head.p[0], head.p[1], 0, globe))
      const time = performance.now() / 1000
      cars.forEach((c, i) => {
        const d = f.head - ((i * (CAR_M + GAP_M) + CAR_M / 2) * k) / 1000
        const { p, heading } = pointAt(f.line, d)
        c.group.matrix.copy(place(p, heading + (c.reverse ? 180 : 0), k, globe, 0.4))
        c.group.matrixWorldNeedsUpdate = true
        c.uniforms.uTime.value = time
      })
      updateTrack(f, k, globe)
      const pulse = (time % 2) / 2
      ring.matrix.copy(place(head.p, 0, k * (16 + pulse * 30), globe, 0.2))
      ;(ring.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - pulse)
      ring.matrixWorldNeedsUpdate = true
      drawScene(renderer, map, args, origin, scene, camera)
      map.triggerRepaint()
    },
  }

  return {
    show() {
      if (!map.getLayer(HOLO_LAYER)) map.addLayer(layer)
    },
    hide() {
      if (map.getLayer(HOLO_LAYER)) map.removeLayer(HOLO_LAYER)
    },
    destroy() {
      this.hide()
      for (const c of cars) dispose(c.group)
      for (const o of [rails, sleepers, ring]) dispose(o)
    },
  }
}
