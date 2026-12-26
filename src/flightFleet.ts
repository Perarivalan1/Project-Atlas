// 3D mode: every flight in view as a model, sized by altitude, drawn with instancing so thousands stay cheap.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl'
import { colour, createAirliner, createAltitudeLegend, modelMatrix } from './flightSky'
import { loadFleetGeometries } from './flightModel'

export interface FleetPlane {
  hex: string
  lat: number
  lon: number
  altFt: number
  headingDeg: number
}

const LAYER = 'atlas-fleet'
const MAX = window.matchMedia('(pointer: coarse)').matches ? 1500 : 4000 // fewer on phones
const DETAIL_MAX = 60 // up to this many, when zoomed in, use the full model
/** Real length (about 40 m) once that is visible; further out, a small symbol that shrinks with the globe. */
const sizePx = (zoom: number, metresPerPx: number) => Math.max(Math.min(22, Math.max(7, 7 + (zoom - 3) * 1.7)), 40 / metresPerPx)

/** Fixes the shading into vertex colours. */
function bake(geo: THREE.BufferGeometry, hex: number) {
  const n = geo.attributes.normal
  const base = new THREE.Color(hex)
  const colours: number[] = []
  for (let i = 0; i < n.count; i++) colours.push(...base.clone().multiplyScalar(0.72 + 0.28 * Math.max(0, n.getY(i))).toArray())
  return geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3))
}

function simpleModel() {
  const wing = (pts: number[][]) =>
    new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, z))), { depth: 0.12, bevelEnabled: false }).rotateX(Math.PI / 2)
  const parts = [
    new THREE.CylinderGeometry(0.45, 0.45, 7, 6).rotateX(Math.PI / 2).toNonIndexed(),
    new THREE.ConeGeometry(0.45, 1.4, 6).rotateX(-Math.PI / 2).translate(0, 0, -4.2).toNonIndexed(),
    wing([[0, -1.3], [4.7, 1.4], [4.7, 1.9], [0, 0.8], [-4.7, 1.9], [-4.7, 1.4]]),
    wing([[0, 2.4], [2, 3.8], [2, 4.3], [0, 3.7], [-2, 4.3], [-2, 3.8]]),
    new THREE.BoxGeometry(0.1, 1.7, 1).translate(0, 0.9, 3).toNonIndexed(),
  ]
  return bake(mergeGeometries(parts), 0xf4f7fa)
}

function detailedModel() {
  const { plane, materials } = createAirliner()
  const parts: THREE.BufferGeometry[] = []
  for (const o of plane.children) {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) continue
    const material = o.material as THREE.MeshBasicMaterial
    parts.push(bake(o.geometry, material.color?.getHex() ?? 0xf4f7fa))
  }
  const merged = mergeGeometries(parts)
  plane.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
  for (const m of materials) m.dispose()
  return merged
}

export function createFleetView(map: MapLibreMap, getPlanes: () => FleetPlane[]) {
  const scene = new THREE.Scene()
  const camera = new THREE.Camera()
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
  const simple = new THREE.InstancedMesh(simpleModel(), material, MAX)
  const detail = new THREE.InstancedMesh(detailedModel(), material, DETAIL_MAX)
  let destroyed = false
  let usingCustomGeo = false
  void loadFleetGeometries()
    .then((geos) => {
      if (destroyed) return
      const oldSimple = simple.geometry
      const oldDetail = detail.geometry
      simple.geometry = geos.simple
      detail.geometry = geos.detail
      oldSimple.dispose()
      oldDetail.dispose()
      usingCustomGeo = true
      builtView = '' // force matrix refresh so the newly loaded model renders right away
      map.triggerRepaint()
    })
    .catch((err: unknown) => {
      console.warn('Failed to load /models/a320.glb for fleet view, keeping fallback model:', err)
    })
  const earth = new THREE.Mesh(new THREE.SphereGeometry(0.999, 64, 48), new THREE.MeshBasicMaterial({ colorWrite: false }))
  earth.renderOrder = -1
  // a line down to the ground under each aircraft, coloured by altitude
  const linePos = new THREE.BufferAttribute(new Float32Array(MAX * 6), 3)
  const lineCol = new THREE.BufferAttribute(new Float32Array(MAX * 6), 3)
  const lineGeo = new THREE.BufferGeometry().setAttribute('position', linePos).setAttribute('color', lineCol)
  const lineMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 })
  const lines = new THREE.LineSegments(lineGeo, lineMat)
  scene.add(earth, simple, detail, lines)
  const legend = createAltitudeLegend()
  const note = document.createElement('div')
  note.style.cssText = 'margin-top:10px;font-size:10px;color:#7c8794'
  legend.append(note)
  legend.hidden = true
  map.getContainer().append(legend)
  scene.traverse((o) => (o.frustumCulled = false))
  const origin = new THREE.Vector3()
  const scratchM = new THREE.Matrix4()
  const scratchTurn = new THREE.Matrix4()
  const scratchScale = new THREE.Vector3()
  const scratchA = new THREE.Vector3()
  const scratchB = new THREE.Vector3()
  const scratchEye = new THREE.Vector3()
  const scratchHit = new THREE.Vector3()
  const scratchCamOff = new THREE.Matrix4()
  const scratchTint = new THREE.Color()
  const whiteTint = new THREE.Color(0xffffff)
  let renderer: THREE.WebGLRenderer | undefined
  let builtFor: FleetPlane[] | undefined
  let builtView = ''
  let placed: Array<{ hex: string; at: THREE.Vector3; size: number }> = []

  function place(list: FleetPlane[], zoom: number, globe: boolean) {
    const c = map.getCenter()
    origin.setFromMatrixPosition(modelMatrix(c.lng, c.lat, 0, globe))
    const mesh = zoom >= 8 && list.length <= DETAIL_MAX ? detail : simple
    simple.count = detail.count = 0
    mesh.count = Math.min(list.length, MAX)
    placed = []
    // real heights are invisible from far out, so stretch them until 40,000 ft is about 120 px
    const mpp = (40075016 * Math.cos((c.lat * Math.PI) / 180)) / (512 * 2 ** zoom)
    const dragOn = map.dragPan.isEnabled()
    const lift = dragOn ? Math.max(1, Math.min(40, (120 * mpp) / 12192)) : 1 // true height beside a locked flight
    note.textContent = lift > 1.05 ? `Height ×${Math.round(lift)}` : 'True height'
    for (let i = 0; i < mesh.count; i++) {
      const p = list[i]
      const here = modelMatrix(p.lon, p.lat, Math.max(0, p.altFt) * 0.3048 * lift, globe)
      // the flat projection stretches with latitude, the globe does not
      const stretch = globe ? Math.cos((c.lat * Math.PI) / 180) : Math.cos((p.lat * Math.PI) / 180)
      const metresPerPx = (40075016 * stretch) / (512 * 2 ** zoom)
      // beside a locked flight, neighbours are drawn a bit larger so they can be picked out
      const px = dragOn ? sizePx(zoom, metresPerPx) : Math.max(28, 40 / metresPerPx)
      const size = (px * metresPerPx) / 9
      scratchM
        .makeTranslation(-origin.x, -origin.y, -origin.z)
        .multiply(here)
        .multiply(scratchTurn.makeRotationY((-p.headingDeg * Math.PI) / 180))
        .scale(scratchScale.set(size, size, size))
      mesh.setMatrixAt(i, scratchM)
      const shade = colour(p.altFt)
      mesh.setColorAt(i, scratchTint.copy(whiteTint).lerp(shade, 0.52))
      scratchA.setFromMatrixPosition(here).sub(origin)
      scratchB.setFromMatrixPosition(modelMatrix(p.lon, p.lat, 0, globe)).sub(origin)
      linePos.setXYZ(i * 2, scratchA.x, scratchA.y, scratchA.z)
      linePos.setXYZ(i * 2 + 1, scratchB.x, scratchB.y, scratchB.z)
      lineCol.setXYZ(i * 2, shade.r, shade.g, shade.b)
      lineCol.setXYZ(i * 2 + 1, shade.r, shade.g, shade.b)
      placed.push({ hex: p.hex, at: scratchA.clone(), size: px })
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    linePos.needsUpdate = lineCol.needsUpdate = true
    lineGeo.setDrawRange(0, zoom >= 5 ? mesh.count * 2 : 0) // too cluttered on the whole globe
  }

  const layer: CustomLayerInterface = {
    id: LAYER,
    type: 'custom',
    renderingMode: '3d',
    onAdd(_map, gl) {
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext })
      renderer.autoClear = false
    },
    render(_gl, args) {
      const list = getPlanes()
      legend.hidden = !list.length || !map.dragPan.isEnabled() || map.getContainer().clientWidth <= 600 // the locked view has its own legend
      if (!renderer || !list.length) return void (placed = [])
      const zoom = map.getZoom()
      const globe = args.defaultProjectionData.projectionTransition > 0.5
      // only reposition when the aircraft or the scale change, not on every frame
      const view = `${Math.round(zoom * 4)}:${globe}`
      if (list !== builtFor || view !== builtView) {
        builtFor = list
        builtView = view
        place(list, zoom, globe)
      }
      earth.visible = globe
      earth.position.copy(origin).negate()
      camera.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix as unknown as number[])
        .multiply(scratchCamOff.makeTranslation(origin.x, origin.y, origin.z))
      renderer.resetState()
      renderer.setViewport(0, 0, map.getCanvas().width, map.getCanvas().height)
      renderer.clearDepth()
      renderer.render(scene, camera)
    },
  }
  map.addLayer(layer)

  return {
    /** The model under a screen point, if any. */
    hit(point: { x: number; y: number }): string | undefined {
      const { clientWidth: w, clientHeight: h } = map.getCanvas()
      const c = map.getCenter()
      scratchEye.setFromMatrixPosition(modelMatrix(c.lng, c.lat, 0, true))
      const globe = builtView.endsWith('true')
      let best: string | undefined
      let nearest = Infinity
      for (const { hex, at, size } of placed) {
        if (globe && scratchHit.copy(at).add(origin).dot(scratchEye) < 0.2) continue // far side
        scratchHit.copy(at).applyMatrix4(camera.projectionMatrix)
        const d = Math.hypot(((scratchHit.x + 1) / 2) * w - point.x, ((1 - scratchHit.y) / 2) * h - point.y)
        if (d < Math.max(18, size / 2) && d < nearest) [best, nearest] = [hex, d]
      }
      return best
    },
    destroy() {
      destroyed = true
      if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
      if (!usingCustomGeo) {
        simple.geometry.dispose()
        detail.geometry.dispose()
      }
      earth.geometry.dispose()
      material.dispose()
      lineGeo.dispose()
      lineMat.dispose()
      legend.remove()
    },
  }
}
