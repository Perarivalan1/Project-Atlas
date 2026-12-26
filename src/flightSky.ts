// Holographic selected flight, drawn on the real MapLibre globe: aircraft and flown path.
import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl'

export interface SkyFrame {
  hex: string
  lat: number
  lon: number
  altFt: number
  headingDeg: number
  trailKey: string
  trail: Array<[number, number, number]> // lon, lat, altitude ft
}

const LAYER = 'atlas-hologram'
// a few altitude colours (feet), blending smoothly from each one to the next
const STOPS: Array<[number, string]> = [[0, '#ff6a1f'], [10000, '#ffe600'], [20000, '#35f06a'], [30000, '#16d9ff'], [40000, '#c45cff']]
const colour = (ft: number) => {
  const i = STOPS.findIndex((s) => ft < s[0])
  if (i === 0) return new THREE.Color(STOPS[0][1])
  if (i < 0) return new THREE.Color(STOPS[STOPS.length - 1][1])
  const [lo, a] = STOPS[i - 1]
  const [hi, b] = STOPS[i]
  return new THREE.Color(a).lerp(new THREE.Color(b), (ft - lo) / (hi - lo))
}
const EARTH_M = 6371008.8

/** Places a model given in metres (x east, y up, z south) on the map. Uses only public MapLibre API. */
function modelMatrix(lon: number, lat: number, alt: number, globe: boolean) {
  if (!globe) {
    const c = MercatorCoordinate.fromLngLat([lon, lat], alt)
    const s = c.meterInMercatorCoordinateUnits()
    return new THREE.Matrix4().set(s, 0, 0, c.x, 0, 0, s, c.y, 0, s, 0, c.z ?? 0, 0, 0, 0, 1)
  }
  // MapLibre's globe is a unit sphere with y through the north pole
  return new THREE.Matrix4()
    .makeRotationY((lon * Math.PI) / 180)
    .multiply(new THREE.Matrix4().makeRotationX((-lat * Math.PI) / 180))
    .multiply(new THREE.Matrix4().makeTranslation(0, 0, 1 + alt / EARTH_M))
    .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2))
    .scale(new THREE.Vector3(1 / EARTH_M, 1 / EARTH_M, 1 / EARTH_M))
}

export type SkyPlane = Pick<SkyFrame, 'hex' | 'lat' | 'lon' | 'altFt' | 'headingDeg'>

export function createSkyView(map: MapLibreMap, getFrame: () => SkyFrame | null, getTraffic: () => SkyPlane[]) {
  let globe = true
  const model = (lon: number, lat: number, alt: number) => modelMatrix(lon, lat, alt, globe)

  const scene = new THREE.Scene()
  const camera = new THREE.Camera()
  let renderer: THREE.WebGLRenderer | undefined

  // A shaded, slightly see-through airliner. Normal blending and darker shading keep its shape
  // readable over bright ground (glowing "additive" colours washed out to white).
  const fill = new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    uniforms: { time: { value: 0 } },
    vertexShader: `varying vec3 vN; varying vec3 vP;
      void main() { vN = normal; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float time; varying vec3 vN; varying vec3 vP;
      void main() {
        float lit = max(dot(normalize(vN), normalize(vec3(0.45, 0.8, -0.4))), 0.0);
        vec3 c = mix(vec3(0.06, 0.22, 0.34), vec3(0.45, 0.76, 0.86), lit);
        c *= 0.93 + 0.07 * sin(vP.z * 12.0 - time * 3.0); // faint hologram scan lines
        gl_FragColor = vec4(c, 0.93);
      }`,
  })
  const wire = new THREE.LineBasicMaterial({ color: 0x8cecff, transparent: true, opacity: 0.55 })
  const plane = new THREE.Group()
  plane.matrixAutoUpdate = false
  const part = (geo: THREE.BufferGeometry, x = 0, y = 0, z = 0, material: THREE.Material = fill) => {
    const m = new THREE.Mesh(geo, material)
    m.position.set(x, y, z)
    // outline only the sharp edges, so curved surfaces stay smooth
    if (material === fill) m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), wire))
    plane.add(m)
  }
  const slab = (pts: number[][], depth = 0.1) =>
    new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, z))), { depth, bevelEnabled: false }).rotateX(Math.PI / 2)
  const solid = (color: number) => new THREE.MeshBasicMaterial({ color })
  const dark = solid(0x06202f)
  // fuselage, turned from its side profile; nose towards -z (north)
  const profile = [[0, -4.6], [0.12, -4.2], [0.34, -3.2], [0.46, -2], [0.46, 2.4], [0.42, 3.3], [0.28, 3.9], [0.1, 4.35], [0, 4.5]]
  part(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 20).rotateX(Math.PI / 2))
  // swept, tapered wings and tailplanes, then the fin
  part(slab([[0, -1.3], [4.7, 1.35], [4.7, 1.8], [1.6, 0.75], [0, 0.8], [-1.6, 0.75], [-4.7, 1.8], [-4.7, 1.35]]), 0, -0.12)
  part(slab([[0, 2.9], [1.9, 4.25], [1.9, 4.6], [0, 4.05], [-1.9, 4.6], [-1.9, 4.25]], 0.07), 0, 0.1)
  part(slab([[0.3, 2.5], [2.1, 4.15], [2.1, 4.65], [0.3, 4.15]], 0.08).rotateZ(Math.PI / 2), -0.04)
  for (const x of [-1.6, 1.6]) {
    part(new THREE.CylinderGeometry(0.3, 0.22, 1.3, 16).rotateX(-Math.PI / 2), x, -0.5, -0.15)
    part(new THREE.CircleGeometry(0.23, 16).rotateY(Math.PI), x, -0.5, -0.81, dark) // engine intake
  }
  part(new THREE.BoxGeometry(0.46, 0.08, 0.3), 0, 0.33, -3.3, dark) // cockpit windows
  for (const x of [-0.46, 0.46]) part(new THREE.BoxGeometry(0.03, 0.07, 3.9), x, 0.08, 0.1, dark) // cabin windows
  part(new THREE.SphereGeometry(0.13, 8, 8), -4.7, -0.15, 1.55, solid(0xff3030)) // port light
  part(new THREE.SphereGeometry(0.13, 8, 8), 4.7, -0.15, 1.55, solid(0x30ff60)) // starboard light

  // The path is one continuous tube, so it is real 3D, has no overlapping joints and clips correctly behind the camera
  const ribbon = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }) // solid: see-through overlaps look messy
  const path = new THREE.Mesh(new THREE.BufferGeometry(), ribbon)
  const tail = new THREE.Mesh(new THREE.BufferGeometry(), ribbon) // last report to the aircraft, redrawn every frame
  const sheet = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide })
  const wall = new THREE.Mesh(new THREE.BufferGeometry(), sheet)
  const tailWall = new THREE.Mesh(new THREE.BufferGeometry(), sheet)
  // invisible globe: hides whatever is round the far side of the Earth
  const earth = new THREE.Mesh(new THREE.SphereGeometry(0.999, 96, 64), new THREE.MeshBasicMaterial({ colorWrite: false }))
  earth.renderOrder = -1
  scene.add(earth, wall, tailWall, path, tail, plane)
  plane.traverse((o) => (o.renderOrder = 10))
  scene.traverse((o) => (o.frustumCulled = false))

  // other nearby flights share the model's shapes, without the edge lines, to stay fast
  const lite = plane.clone()
  lite.traverse((o) => o.remove(...o.children.filter((c) => c instanceof THREE.LineSegments)))
  const pool = Array.from({ length: 12 }, () => {
    const g = lite.clone()
    g.matrixAutoUpdate = false
    g.traverse((o) => (o.frustumCulled = false))
    scene.add(g)
    return g
  })

  // ---- camera state ----
  type Mode = 'off' | 'follow' | 'full' | 'free' // free: a flight is selected but you are moving on your own
  let mode: Mode = 'off'
  let flat = false // flat projection, used to follow close up
  let raf = 0
  let repaint: number | undefined
  let frameNow: SkyFrame | null = null // one position per frame for camera and drawing, so they cannot jitter
  let wantZoom = 13
  const cam = { zoom: 13, pitch: 60, alt: 0, heading: 0, dLon: 0, dLat: 0 }
  let look = 0
  let tilt = 72
  let fullScale = 1
  let showsSelected = false
  let terrain: ReturnType<MapLibreMap['getTerrain']> = null
  const onScreen: Array<{ hex: string; x: number; y: number }> = []
  const origin = new THREE.Vector3()
  let built = ''
  map.setMaxPitch(85)

  /** Builds a tube through [lon, lat, altitude ft] points, `width` across in world units. */
  function build(mesh: THREE.Mesh, under: THREE.Mesh, trail: SkyFrame['trail'], width: number, smooth: boolean, height: (ft: number) => number) {
    // altitude is scaled to the size of a degree, or it would dominate the curve and bend it sideways
    const FT = 100000
    const fixes: THREE.Vector3[] = []
    for (const [lon, lat, ft] of trail) {
      const prev = fixes[fixes.length - 1]
      const x = prev ? prev.x + ((((lon - prev.x) % 360) + 540) % 360) - 180 : lon
      if (!prev || Math.abs(x - prev.x) + Math.abs(lat - prev.y) > 1e-5) fixes.push(new THREE.Vector3(x, lat, ft / FT))
    }
    const samples: THREE.Vector3[] = fixes.slice(0, 1)
    const curve = new THREE.CatmullRomCurve3(fixes, false, 'centripetal')
    for (let i = 1; i < fixes.length; i++) {
      const [a, b] = [fixes[i - 1], fixes[i]]
      const steps = smooth ? Math.min(40, Math.max(4, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.05))) : 1
      for (let s = 1; s <= steps; s++) {
        const v = s === steps ? b.clone() : curve.getPoint((i - 1 + s / steps) / (fixes.length - 1))
        v.z = Math.max(Math.min(a.z, b.z), Math.min(Math.max(a.z, b.z), v.z))
        samples.push(v)
      }
    }
    const points = samples.map((v) => new THREE.Vector3().setFromMatrixPosition(model(v.x, v.y, height(v.z * FT))).sub(origin))
    const SIDES = 6
    const pos: number[] = []
    const col: number[] = []
    const index: number[] = []
    points.forEach((p, i) => {
      const dir = points[Math.min(i + 1, points.length - 1)].clone().sub(points[Math.max(i - 1, 0)]).normalize()
      const up = globe ? p.clone().add(origin).normalize() : new THREE.Vector3(0, 0, 1)
      const side = dir.clone().cross(up).normalize()
      const top = side.clone().cross(dir).normalize()
      const c = colour(samples[i].z * FT)
      for (let k = 0; k < SIDES; k++) {
        const angle = (k / SIDES) * Math.PI * 2
        pos.push(...p.clone().addScaledVector(side, (Math.cos(angle) * width) / 2).addScaledVector(top, (Math.sin(angle) * width) / 2).toArray())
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
      wallCol.push(c.r, c.g, c.b, 0.38, c.r, c.g, c.b, 0.06)
      const a = (i - 1) * 2
      if (i > 0) wallIndex.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    })
    under.geometry.dispose()
    under.geometry = new THREE.BufferGeometry()
    under.geometry.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3))
    under.geometry.setAttribute('color', new THREE.Float32BufferAttribute(wallCol, 4))
    under.geometry.setIndex(wallIndex)
    mesh.geometry.dispose()
    mesh.geometry = new THREE.BufferGeometry()
    mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    mesh.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    mesh.geometry.setIndex(index)
  }

  const layer: CustomLayerInterface = {
    id: LAYER,
    type: 'custom',
    renderingMode: '3d',
    onAdd(_map, gl) {
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext, antialias: true })
      renderer.autoClear = false
    },
    render(_gl, args) {
      const zoom = map.getZoom()
      const f = mode === 'off' ? null : (frameNow ?? getFrame())
      const traffic = getTraffic()
      onScreen.length = 0
      showsSelected = !!f && (mode === 'full' || zoom >= 9)
      if (!renderer || (!f && !traffic.length)) return
      globe = args.defaultProjectionData.projectionTransition > 0.5
      const centre = map.getCenter()
      const lat = f?.lat ?? centre.lat
      const step = Math.round(zoom * 2) / 2
      const mppAt = (z: number) => (40075016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** z)
      // real height when flying alongside; otherwise squeezed so aircraft stay in view above their position
      const scale = mode === 'full' ? fullScale : mode === 'follow' && flat ? 1 : Math.min(2, (150 * mppAt(step)) / 12000)
      const height = (ft: number) => Math.max(0, ft) * 0.3048 * scale
      const main = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[])
      const length = Math.max(28, Math.min(70, 28 + (zoom - 9) * 9))

      let flown: SkyFrame['trail'] = []
      let altFt = 0
      if (f) {
        altFt = mode === 'follow' && flat ? cam.alt / 0.3048 : f.altFt
        // the recorded path must end behind the drawn aircraft, or the last piece runs back over it
        const h = (f.headingDeg * Math.PI) / 180
        const ahead = ([lon, at]: number[]) => {
          const east = (((lon - f.lon + 540) % 360) - 180) * Math.cos((f.lat * Math.PI) / 180)
          return Math.hypot(east, at - f.lat) < 0.7 && east * Math.sin(h) + (at - f.lat) * Math.cos(h) > -0.003
        }
        let end = f.trail.length
        while (end > 0 && ahead(f.trail[end - 1])) end--
        flown = f.trail.slice(0, end)
      }
      const unit = globe ? 1 / EARTH_M : MercatorCoordinate.fromLngLat([centre.lng, lat]).meterInMercatorCoordinateUnits()
      const width = 3.5 * mppAt(zoom) * unit
      const key = f ? `${f.trailKey}:${flown.length}:${scale}:${globe}:${step}` : `none:${globe}:${step}`
      if (key !== built) {
        built = key
        origin.setFromMatrixPosition(f ? model(f.lon, f.lat, height(altFt)) : model(centre.lng, centre.lat, 0))
        build(path, wall, flown, width, true, height)
      }
      const last = flown[flown.length - 1]
      build(tail, tailWall, f && last ? [last, [f.lon, f.lat, altFt]] : [], width, false, height)

      const canvas = map.getCanvas()
      const box = map.getContainer()
      const place = (g: THREE.Group, p: SkyPlane, ft: number, heading: number, px: number) => {
        const at = model(p.lon, p.lat, height(ft))
        const size = (px * mppAt(zoom)) / 9
        g.matrix
          .makeTranslation(-origin.x, -origin.y, -origin.z)
          .multiply(at)
          .multiply(new THREE.Matrix4().makeRotationY((-heading * Math.PI) / 180))
          .scale(new THREE.Vector3(size, size, size))
        g.matrixWorldNeedsUpdate = true
        const v = new THREE.Vector4(at.elements[12], at.elements[13], at.elements[14], 1).applyMatrix4(main)
        if (v.w > 0) onScreen.push({ hex: p.hex, x: ((v.x / v.w + 1) / 2) * box.clientWidth, y: ((1 - v.y / v.w) / 2) * box.clientHeight })
      }
      plane.visible = showsSelected
      if (f && showsSelected) place(plane, f, altFt, mode === 'follow' ? cam.heading : f.headingDeg, mode === 'full' ? 30 : length * 1.15)
      pool.forEach((g, i) => {
        const p = traffic[i]
        g.visible = !!p
        if (p) place(g, p, p.altFt, p.headingDeg, length)
      })

      earth.position.copy(origin).negate()
      earth.visible = globe
      fill.uniforms.time.value = performance.now() / 1000
      camera.projectionMatrix.copy(main).multiply(new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z))
      renderer.resetState()
      renderer.setViewport(0, 0, canvas.width, canvas.height)
      renderer.clearDepth()
      renderer.render(scene, camera)
      // following already redraws every frame; otherwise about 20 times a second is enough
      repaint ??= window.setTimeout(() => {
        repaint = undefined
        map.triggerRepaint()
      }, 50)
    },
  }

  // ---- controls ----
  const box = map.getCanvasContainer()
  const pointers = new Map<number, [number, number]>()
  let dragged = 0
  const right = () => (map.getContainer().clientWidth <= 600 ? 0 : 356) // room for the flight card
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

  const legend = document.createElement('div')
  legend.style.cssText = 'position:absolute;top:70px;left:16px;z-index:5;padding:8px 10px;border-radius:8px;background:rgba(7,11,17,.85);color:#dbe4ee;font:11px/1.7 system-ui,sans-serif;pointer-events:none;white-space:pre'
  const bar = document.createElement('div')
  bar.style.cssText = `width:130px;height:6px;border-radius:3px;background:linear-gradient(90deg,${STOPS.map((x) => x[1]).join()})`
  legend.append(bar, '0          20k       40k ft')

  const views = document.createElement('div')
  views.style.cssText = 'position:absolute;bottom:16px;left:50%;transform:translateX(-50%);z-index:7;display:flex;align-items:center;gap:4px;padding:5px;border-radius:99px;background:rgba(7,11,17,.9);border:1px solid #232d38;color:#dbe4ee;font:600 12px system-ui,sans-serif;white-space:nowrap'
  const [followButton, fullButton] = ['Follow flight', 'Full path'].map((text, i) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = text
    b.style.cssText = 'border:0;border-radius:99px;padding:7px 14px;color:inherit;font:inherit;cursor:pointer'
    b.onclick = () => (i ? showFullPath() : chase())
    views.append(b)
    return b
  })
  const hint = document.createElement('span')
  hint.textContent = 'WASD move · Q/E turn · R/F tilt'
  hint.style.cssText = 'padding:0 10px;font-weight:400;color:#7f93a3'
  views.append(hint)
  const setMode = (m: Mode) => {
    mode = m
    followButton.style.background = m === 'follow' ? '#14506b' : 'transparent'
    fullButton.style.background = m === 'full' ? '#14506b' : 'transparent'
  }

  const down = (e: PointerEvent) => {
    if (mode !== 'follow') return
    if (!pointers.size) dragged = 0
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  }
  const move = (e: PointerEvent) => {
    const o = pointers.get(e.pointerId)
    if (!o) return
    const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1]
    if (other) {
      const before = Math.hypot(o[0] - other[0], o[1] - other[1])
      const after = Math.hypot(e.clientX - other[0], e.clientY - other[1])
      if (before && after) wantZoom = clamp(wantZoom + Math.log2(after / before), 4, 16)
      dragged += 10
    } else {
      look += (e.clientX - o[0]) * 0.3
      tilt = clamp(tilt - (e.clientY - o[1]) * 0.25, 0, 85)
      dragged += Math.abs(e.clientX - o[0]) + Math.abs(e.clientY - o[1])
    }
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  }
  const up = (e: PointerEvent) => void pointers.delete(e.pointerId)
  const wheel = (e: WheelEvent) => {
    if (mode !== 'follow') return
    e.preventDefault()
    wantZoom = clamp(wantZoom - e.deltaY * 0.0018, 4, 16)
  }
  box.addEventListener('pointerdown', down)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  box.addEventListener('wheel', wheel, { passive: false })

  // ---- walking around with the keyboard ----
  const MOVES = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF']
  const keys = new Set<string>()
  let walking = 0
  let before = 0
  let fast = false
  function walk(t: number) {
    if (!keys.size) return void (walking = 0)
    const dt = Math.min(0.05, (t - before) / 1000)
    before = t
    const k = (plus: string, minus: string) => Number(keys.has(plus)) - Number(keys.has(minus))
    const px = (fast ? 1000 : 350) * dt
    map.panBy([k('KeyD', 'KeyA') * px, k('KeyS', 'KeyW') * px], { duration: 0 })
    map.jumpTo({ bearing: map.getBearing() + k('KeyE', 'KeyQ') * 70 * dt, pitch: clamp(map.getPitch() + k('KeyR', 'KeyF') * 45 * dt, 0, 85) })
    walking = requestAnimationFrame(walk)
  }
  const keyDown = (e: KeyboardEvent) => {
    fast = e.shiftKey
    if (!MOVES.includes(e.code) || e.ctrlKey || e.metaKey || e.altKey || e.target instanceof HTMLInputElement) return
    if (mode === 'follow' || mode === 'full') detach()
    keys.add(e.code)
    if (!walking) {
      before = performance.now()
      walking = requestAnimationFrame(walk)
    }
  }
  const keyUp = (e: KeyboardEvent) => {
    fast = e.shiftKey
    keys.delete(e.code)
  }
  const blur = () => keys.clear()
  window.addEventListener('keydown', keyDown)
  window.addEventListener('keyup', keyUp)
  window.addEventListener('blur', blur)

  function gestures(on: boolean) {
    for (const h of [map.dragPan, map.dragRotate, map.scrollZoom, map.boxZoom, map.doubleClickZoom, map.touchZoomRotate, map.touchPitch, map.keyboard]) {
      if (on) h.enable()
      else h.disable()
    }
  }

  function projection(toFlat: boolean) {
    if (flat === toFlat) return
    flat = toFlat
    map.setProjection({ type: toFlat ? 'mercator' : 'globe' })
    map.setCenterClampedToGround(!toFlat)
  }

  /** Stays with the aircraft. Scroll or pinch to zoom, drag to look around it. */
  function chase() {
    const f = getFrame()
    if (!f) return
    const c = map.getCenter()
    map.stop()
    keys.clear()
    cam.zoom = map.getZoom()
    cam.pitch = map.getPitch()
    cam.dLon = ((((c.lng - f.lon) % 360) + 540) % 360) - 180
    cam.dLat = c.lat - f.lat
    cam.alt = f.altFt * 0.3048
    cam.heading = f.headingDeg
    wantZoom = 13
    look = 0
    tilt = 72
    setMode('follow')
    gestures(false)
  }

  /** Hands the camera back to you, keeping the flight selected. */
  function detach() {
    frameNow = null
    pointers.clear()
    projection(false)
    gestures(true)
    setMode('free')
  }

  /** The whole recorded path in 3D on the globe, seen from one side. */
  function showFullPath() {
    const f = getFrame()
    if (!f) return
    detach()
    setMode('full')
    const unit = ([lon, lat]: number[]) => new THREE.Vector3().setFromMatrixPosition(modelMatrix(lon, lat, 0, true))
    const points = [...f.trail.map(unit), unit([f.lon, f.lat])]
    const mid = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).normalize()
    const spread = clamp(Math.max(...points.map((p) => mid.angleTo(p))), 0.003, 1.4)
    const lat = Math.asin(mid.y)
    const lon = Math.atan2(mid.x, mid.z)
    const room = Math.max(200, Math.min(map.getContainer().clientWidth - right(), map.getContainer().clientHeight))
    const zoom = clamp(Math.log2((0.32 * room * 2 * Math.PI * Math.cos(lat)) / (512 * Math.sin(spread))), 2, 9.5)
    const top = Math.max(1000, f.altFt, ...f.trail.map((p) => p[2])) * 0.3048
    fullScale = Math.round(clamp((90 * 40075016 * Math.cos(lat)) / (512 * 2 ** zoom) / top, 1, 40))
    const start = f.trail[0] ?? [f.lon, f.lat, 0]
    const course = (Math.atan2((((f.lon - start[0] + 540) % 360) - 180) * Math.cos(lat), f.lat - start[1]) * 180) / Math.PI
    map.flyTo({ center: [(lon * 180) / Math.PI, (lat * 180) / Math.PI], zoom, pitch: 55, bearing: course - 70, padding: { top: 0, bottom: 0, left: 0, right: right() }, duration: 1800, essential: true })
  }

  function follow() {
    if (mode === 'off') return
    raf = requestAnimationFrame(follow)
    if (mode !== 'follow') return
    const f = getFrame()
    if (!f) return
    if (map.isEasing()) return detach() // something else (Home, a search) is moving the camera
    frameNow = f
    cam.zoom += (wantZoom - cam.zoom) * 0.12
    cam.pitch += (tilt - cam.pitch) * 0.2
    cam.alt += (f.altFt * 0.3048 - cam.alt) * 0.05 // reports arrive in steps: climb and turn smoothly
    cam.heading += (((((f.headingDeg - cam.heading) % 360) + 540) % 360) - 180) * 0.05
    cam.dLon *= 0.9
    cam.dLat *= 0.9
    // close up the camera is lifted to the aircraft's height; further out it is the round globe
    projection(flat ? cam.zoom > 10.8 : cam.zoom > 11.2)
    map.jumpTo({
      center: [f.lon + cam.dLon, f.lat + cam.dLat],
      ...(flat ? { elevation: cam.alt } : {}),
      zoom: cam.zoom,
      pitch: cam.pitch,
      bearing: cam.heading + look,
      padding: { top: 0, bottom: 0, left: 0, right: right() },
    })
  }

  function release() {
    frameNow = null
    cancelAnimationFrame(raf)
    pointers.clear()
    legend.remove()
    views.remove()
    projection(false)
    gestures(true)
    setMode('off')
    built = ''
  }

  map.addLayer(layer)

  return {
    start() {
      if (!getFrame()) return
      release()
      // terrain is the heaviest thing to draw with a tilted, moving camera
      const current = map.getTerrain()
      if (current) {
        terrain = current
        map.setTerrain(null)
      }
      map.getContainer().append(legend, views)
      chase()
      raf = requestAnimationFrame(follow)
    },
    stop() {
      if (mode === 'off') return
      release()
      if (terrain) map.setTerrain(terrain)
      map.easeTo({ zoom: Math.min(map.getZoom(), 9), pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 900 })
    },
    /** The aircraft whose 3D model is under this point, if any. */
    hit(p: { x: number; y: number }) {
      return onScreen.find((o) => Math.hypot(o.x - p.x, o.y - p.y) < 26)?.hex
    },
    get showsSelected() {
      return showsSelected
    },
    /** True when the last press was a look-around drag, so it is not treated as a click. */
    consumeDrag() {
      const was = mode === 'follow' && dragged > 5
      dragged = 0
      return was
    },
    get isActive() {
      return mode !== 'off'
    },
    destroy() {
      window.clearTimeout(repaint)
      cancelAnimationFrame(walking)
      if (map.style) release()
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', blur)
      box.removeEventListener('pointerdown', down)
      box.removeEventListener('wheel', wheel)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (map.style && map.getLayer(LAYER)) map.removeLayer(LAYER)
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
      for (const m of [fill, wire, ribbon, sheet, earth.material]) (m as THREE.Material).dispose()
    },
  }
}
