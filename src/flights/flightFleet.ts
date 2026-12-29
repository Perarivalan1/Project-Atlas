// 3D mode: every flight in view as a model, sized by altitude, drawn with instancing so thousands stay cheap.
import * as THREE from 'three'
import { acquireRenderer, drawScene, options, releaseRenderer } from '../core/engine3d'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl'
import { colour, createAirliner, createAltitudeLegend, modelMatrix, modelMatrixInto } from './flightSky'
import { loadFleetGeometries } from './flightModel'

export interface FleetPlane {
  hex: string
  lat: number
  lon: number
  altFt: number
  headingDeg: number
  speedKt: number
}

const LAYER = 'atlas-fleet'
const MAX = window.matchMedia('(pointer: coarse)').matches ? 1500 : 4000 // fewer on phones
const PHONE = window.matchMedia('(pointer: coarse)').matches
const DETAIL_MAX = PHONE ? 8 : 24 // nearest to the view centre, when zoomed in
const MID_MAX = PHONE ? 40 : 90
const GLIDE_MAX_S = 10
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
  const uT = { value: 0 }
  /** Moves each vertex or instance along its velocity on the GPU. */
  const glide = <M extends THREE.Material>(m: M) => {
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uT = uT
      shader.vertexShader = 'attribute vec3 aVel;\nuniform float uT;\n' + shader.vertexShader.replace('#include <project_vertex>', `
        vec4 mvPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        mvPosition.xyz += aVel * uT;
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;`)
    }
    m.customProgramCacheKey = () => 'atlas-glide'
    return m
  }
  const material = glide(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
  const velocity = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3)
  const tier = (geo: THREE.BufferGeometry, n: number) => new THREE.InstancedMesh(geo.setAttribute('aVel', velocity(n)), material, n)
  const low = tier(simpleModel(), MAX)
  const mid = tier(simpleModel(), MID_MAX)
  const detail = tier(detailedModel(), DETAIL_MAX)
  let destroyed = false
  // the 4.7 MB model is only needed once there is something to draw in 3D
  let requested = false
  const loadModel = () => void loadFleetGeometries()
    .then((geos) => {
      if (destroyed) return
      for (const [mesh, geo, n] of [[mid, geos.simple, MID_MAX], [detail, geos.detail, DETAIL_MAX]] as const) {
        mesh.geometry.dispose()
        mesh.geometry = geo.clone().setAttribute('aVel', velocity(n)) // the cached original stays untouched
      }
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
  const lineVel = new THREE.BufferAttribute(new Float32Array(MAX * 6), 3)
  const lineGeo = new THREE.BufferGeometry().setAttribute('position', linePos).setAttribute('color', lineCol).setAttribute('aVel', lineVel)
  const lineMat = glide(new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 }))
  const lines = new THREE.LineSegments(lineGeo, lineMat)
  scene.add(earth, low, mid, detail, lines)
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
  const scratchTint = new THREE.Color()
  const whiteTint = new THREE.Color(0xffffff)
  let renderer: THREE.WebGLRenderer | undefined
  let builtFor: FleetPlane[] | undefined
  let builtView = ''
  // where each aircraft is, as flat arrays (no per-aircraft objects, so rebuilding the list makes no garbage)
  let placedHex: string[] = []
  let placedAt = new Float64Array(MAX * 3)
  let placedVel = new Float64Array(MAX * 3)
  let placedPx = new Float32Array(MAX)
  let placedCount = 0
  const scratchHere = new THREE.Matrix4()
  const scratchNext = new THREE.Matrix4()
  const scratchVel = new THREE.Vector3()
  let listAt = 0
  let moving = false

  function place(list: FleetPlane[], zoom: number, globe: boolean) {
    const c = map.getCenter()
    origin.setFromMatrixPosition(modelMatrix(c.lng, c.lat, 0, globe))
    low.count = mid.count = detail.count = 0
    placedCount = 0
    placedHex = []
    moving = false
    const { clientWidth, clientHeight } = map.getCanvas()
    // nearest the view centre first, so they get the best models
    const ranked = list.slice(0, MAX).map((p) => {
      const s = map.project([p.lon, p.lat])
      return { p, d: Math.hypot(s.x - clientWidth / 2, s.y - clientHeight / 2) }
    }).sort((a, b) => a.d - b.d)
    // real heights are invisible from far out, so stretch them until 40,000 ft is about 120 px
    const mpp = (40075016 * Math.cos((c.lat * Math.PI) / 180)) / (512 * 2 ** zoom)
    const dragOn = map.dragPan.isEnabled()
    // zoomed in, the camera is lower than a cruising jet: squeeze heights so every plane stays below it
    const cameraM = 1.5 * map.getCanvas().clientHeight * mpp * Math.cos((map.getPitch() * Math.PI) / 180)
    const lift = dragOn ? Math.min(40, Math.max(1, (120 * mpp) / 12192), Math.max(0.005, (0.3 * cameraM) / 12192)) : 1
    note.textContent = lift > 1.05 ? `Height ×${Math.round(lift)}` : lift < 0.95 ? 'Heights compressed' : 'True height'
    for (let i = 0; i < ranked.length; i++) {
      const { p, d } = ranked[i]
      const mesh = dragOn && zoom >= 8 && d < 500 && detail.count < DETAIL_MAX ? detail : zoom >= 5 && d < 900 && mid.count < MID_MAX ? mid : low
      const slot = mesh.count++
      // terrain is drawn taller than life: raise aircraft by the same excess, and never let them sink into it
      const ground = zoom >= 9 && d < 900 ? (map.queryTerrainElevation([p.lon, p.lat]) ?? 0) : 0
      const trueGround = ground / (map.getTerrain()?.exaggeration ?? 1)
      const floorPx = 40075016 * Math.cos((p.lat * Math.PI) / 180) / (512 * 2 ** zoom)
      const clearance = (sizePx(zoom, floorPx) * floorPx) / 9 // centre of the model to its wheels
      const height = ground + clearance + Math.max(0, p.altFt * 0.3048 - trueGround) * lift
      const here = modelMatrixInto(scratchHere, p.lon, p.lat, height, globe)
      // the flat projection stretches with latitude, the globe does not
      const stretch = globe ? Math.cos((c.lat * Math.PI) / 180) : Math.cos((p.lat * Math.PI) / 180)
      const metresPerPx = (40075016 * stretch) / (512 * 2 ** zoom)
      const px = sizePx(zoom, metresPerPx)
      const size = (px * metresPerPx) / 9
      scratchM
        .makeTranslation(-origin.x, -origin.y, -origin.z)
        .multiply(here)
        .multiply(scratchTurn.makeRotationY((-p.headingDeg * Math.PI) / 180))
        .scale(scratchScale.set(size, size, size))
      mesh.setMatrixAt(slot, scratchM)
      const shade = colour(p.altFt)
      mesh.setColorAt(slot, scratchTint.copy(whiteTint).lerp(shade, 0.52))
      scratchA.setFromMatrixPosition(here).sub(origin)
      scratchB.setFromMatrixPosition(modelMatrixInto(scratchNext, p.lon, p.lat, ground, globe)).sub(origin)
      linePos.setXYZ(i * 2, scratchA.x, scratchA.y, scratchA.z)
      linePos.setXYZ(i * 2 + 1, scratchB.x, scratchB.y, scratchB.z)
      lineCol.setXYZ(i * 2, shade.r, shade.g, shade.b)
      lineCol.setXYZ(i * 2 + 1, shade.r, shade.g, shade.b)
      // where it will be in 10 s, as a velocity in scene units
      const metres = p.speedKt * 5.14444
      const h = (p.headingDeg * Math.PI) / 180
      const next = modelMatrixInto(
        scratchNext,
        p.lon + (metres * Math.sin(h)) / (111320 * Math.max(0.05, Math.cos((p.lat * Math.PI) / 180))),
        p.lat + (metres * Math.cos(h)) / 111320,
        height,
        globe,
      )
      const vel = scratchVel.setFromMatrixPosition(next).sub(origin).sub(scratchA).divideScalar(10)
      ;(mesh.geometry.getAttribute('aVel') as THREE.BufferAttribute).setXYZ(slot, vel.x, vel.y, vel.z)
      lineVel.setXYZ(i * 2, vel.x, vel.y, vel.z)
      lineVel.setXYZ(i * 2 + 1, vel.x, vel.y, vel.z)
      moving ||= p.speedKt > 0
      const k = placedCount++
      placedHex.push(p.hex)
      placedAt[k * 3] = scratchA.x
      placedAt[k * 3 + 1] = scratchA.y
      placedAt[k * 3 + 2] = scratchA.z
      placedVel[k * 3] = vel.x
      placedVel[k * 3 + 1] = vel.y
      placedVel[k * 3 + 2] = vel.z
      placedPx[k] = px
    }
    for (const mesh of [low, mid, detail]) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.geometry.getAttribute('aVel').needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }
    linePos.needsUpdate = lineCol.needsUpdate = lineVel.needsUpdate = true
    lineGeo.setDrawRange(0, zoom >= 5 ? ranked.length * 2 : 0) // too cluttered on the whole globe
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
      const list = getPlanes()
      if (list.length && !requested) {
        requested = true
        loadModel()
      }
      legend.hidden = !list.length || !map.dragPan.isEnabled() || map.getContainer().clientWidth <= 600 // the locked view has its own legend
      if (!renderer || !list.length) return void (placedCount = 0)
      const zoom = map.getZoom()
      const globe = args.defaultProjectionData.projectionTransition > 0.5
      // only reposition when the aircraft or the scale change, not on every frame
      const c = map.getCenter()
      const cell = 2 ** zoom / 40 // re-rank detail levels after panning roughly 60 px
      const panned = map.dragPan.isEnabled() ? `${Math.round(c.lng * cell)}:${Math.round(c.lat * cell)}` : 'locked'
      const view = `${panned}:${Math.round(zoom * 4)}:${Math.round(map.getPitch() / 5)}:${globe}`
      if (list !== builtFor || view !== builtView) {
        if (list !== builtFor) listAt = performance.now()
        builtFor = list
        builtView = view
        place(list, zoom, globe)
      }
      earth.visible = globe
      earth.position.copy(origin).negate()
      const age = (performance.now() - listAt) / 1000
      lines.visible = options.altitudeLines
      uT.value = Math.min(GLIDE_MAX_S, age)
      drawScene(renderer, map, args, origin, scene, camera)
      // further out than zoom 5 the movement is too small to see
      if (moving && zoom >= 5 && age < GLIDE_MAX_S) map.triggerRepaint()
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
      for (let k = 0; k < placedCount; k++) {
        const t = uT.value
        scratchB.set(placedAt[k * 3] + placedVel[k * 3] * t, placedAt[k * 3 + 1] + placedVel[k * 3 + 1] * t, placedAt[k * 3 + 2] + placedVel[k * 3 + 2] * t)
        if (globe && scratchHit.copy(scratchB).add(origin).dot(scratchEye) < 0.2) continue // far side
        scratchHit.copy(scratchB).applyMatrix4(camera.projectionMatrix)
        const d = Math.hypot(((scratchHit.x + 1) / 2) * w - point.x, ((1 - scratchHit.y) / 2) * h - point.y)
        if (d < Math.max(18, placedPx[k] / 2) && d < nearest) [best, nearest] = [placedHex[k], d]
      }
      return best
    },
    destroy() {
      destroyed = true
      if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
      for (const mesh of [low, mid, detail]) mesh.geometry.dispose()
      earth.geometry.dispose()
      material.dispose()
      lineGeo.dispose()
      lineMat.dispose()
      legend.remove()
    },
  }
}
