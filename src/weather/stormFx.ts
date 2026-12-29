// Weather around the selected aircraft in the 3D chase view: cloud layers, storm towers, rain/ice, lightning, turbulence.
// Conditions come from Open-Meteo; cloud shapes, lightning and shaking are simulated from them.
import * as THREE from 'three'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { createCloudVolume } from './cloudVolume'
import { clock } from '../flights/replay'

export interface StormState {
  show: boolean
  lat: number
  lon: number
  altM: number
  headingDeg: number
  gsKt: number
  /** camera to aircraft, metres: sets the size of the effects */
  cameraM: number
  /** maps metres east / up / south at the aircraft into the scene */
  place: THREE.Matrix4
  origin: THREE.Vector3
}

const PHONE = window.matchMedia('(pointer: coarse)').matches
const CALM = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const TIMELAPSE = 8 // clouds pass this much faster than real, or they barely seem to move
const LEVELS = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200]
const HEIGHTS = [110, 800, 1500, 3000, 4200, 5600, 7200, 9200, 10400, 11800]
// base m, top m, puffs, puff size (share of camera distance), shade
const LAYERS = [
  [600, 2200, 110, 0.11, 0.9], // low
  [3000, 5500, 80, 0.1, 0.95], // mid
  [8000, 10500, 50, 0.16, 1], // high
  [900, 12500, 220, 0.13, 0.55], // storm
  [0, 1, 170, 0.09, 1], // wisps around the aircraft, placed relative to it
] as const

const CLOUD_VS = `
attribute vec4 seed; uniform vec3 travel; uniform float half_, base, thick, alt, size, storm;
varying vec2 vUv; varying float vSeed, vFade, vH;
void main(){
  vec2 xz = (fract(seed.xz - travel.xz) - .5) * 2.;
  if (storm > .5) { // gather into three towers
    vec2 c = floor(seed.xz * 3.); xz = (fract((c + .5) / 3. + (fract(seed.xz * 3.) - .5) * .18 * (.6 + seed.y) - travel.xz) - .5) * 2.;
  }
  vec3 p = vec3(xz.x * half_, base + seed.y * thick - alt, xz.y * half_);
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(p, 1.);
  float r = size * (.5 + seed.w) * length(modelMatrix[0].xyz);
  vec2 k = vec2(length(vec3(projectionMatrix[0][0], projectionMatrix[1][0], projectionMatrix[2][0])),
                length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1])));
  clip.xy += position.xy * r * k * vec2(1., .7);
  gl_Position = clip; vUv = position.xy; vSeed = seed.w * 40.; vH = seed.y;
  vFade = (1. - smoothstep(.75, 1., max(abs(xz.x), abs(xz.y)))) * smoothstep(.2, .7, clip.w / (projectionMatrix * modelViewMatrix * vec4(0., 0., 0., 1.)).w);
}`
const CLOUD_FS = `
uniform float shade, flash, alpha, churn; varying vec2 vUv; varying float vSeed, vFade, vH;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
void main(){
  vec2 q = vUv * 2.6 + vSeed + churn * vec2(.35, .2); // slowly boiling
  float d = 1. - length(vUv) + (n(q) * .6 + n(q * 2.7) * .3 + n(q * 6.1) * .15 - .52);
  float a = smoothstep(.05, .7, d) * alpha * vFade;
  if (a < .01) discard;
  float light = shade * (.68 + .25 * vUv.y + .12 * vH);
  gl_FragColor = vec4(vec3(.82, .86, .93) * light + flash * vec3(.55, .6, .8), a);
}`
const RAIN_VS = `
attribute vec3 seed; uniform vec3 travel, dir; uniform float half_, len; varying float vA;
void main(){
  vec3 p = (fract(seed + travel) - .5) * 2. * half_;
  p += dir * len * position.x;
  vA = 1. - position.x;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
}`
const RAIN_FS = `uniform float alpha; varying float vA; void main(){ gl_FragColor = vec4(.72, .84, 1., alpha * (.25 + .75 * vA)); }`

const seeds = (n: number, size: number) => new THREE.InstancedBufferAttribute(Float32Array.from({ length: n * size }, Math.random), size)

export function createStormFx(map: MapLibreMap) {
  const group = new THREE.Group()
  group.matrixAutoUpdate = false
  group.visible = false
  const flashU = { value: 0 }

  const clouds = LAYERS.map(([base, top, count, , shade]) => {
    const max = PHONE ? Math.round(count * 0.55) : count
    const geo = new THREE.InstancedBufferGeometry()
    const quad = new THREE.PlaneGeometry(2, 2)
    geo.index = quad.index
    geo.setAttribute('position', quad.getAttribute('position'))
    geo.setAttribute('seed', seeds(max, 4))
    const mat = new THREE.ShaderMaterial({
      vertexShader: CLOUD_VS,
      fragmentShader: CLOUD_FS,
      transparent: true,
      depthWrite: false,
      uniforms: {
        travel: { value: new THREE.Vector3() }, half_: { value: 1 }, base: { value: base }, thick: { value: top - base },
        alt: { value: 0 }, size: { value: 1 }, storm: { value: shade < 0.6 ? 1 : 0 }, shade: { value: shade }, flash: flashU, alpha: { value: 0.5 }, churn: { value: 0 },
      },
    })
    const mesh = new THREE.Mesh(geo, mat)
    group.add(mesh)
    return { mesh, geo, mat, max }
  })

  const drops = PHONE ? 500 : 1400
  const rainGeo = new THREE.InstancedBufferGeometry()
  rainGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3))
  rainGeo.setAttribute('seed', seeds(drops, 3))
  const rainMat = new THREE.ShaderMaterial({
    vertexShader: RAIN_VS,
    fragmentShader: RAIN_FS,
    transparent: true,
    depthWrite: false,
    uniforms: { travel: { value: new THREE.Vector3() }, dir: { value: new THREE.Vector3() }, half_: { value: 1 }, len: { value: 1 }, alpha: { value: 0.4 } },
  })
  const rain = new THREE.LineSegments(rainGeo, rainMat)
  const boltGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(14 * 3), 3))
  const boltMat = new THREE.LineBasicMaterial({ color: 0xdbe7ff, transparent: true })
  const bolt = new THREE.Line(boltGeo, boltMat)
  const volume = createCloudVolume()
  group.add(rain, bolt, volume.quad)
  group.traverse((o) => (o.frustumCulled = false))

  // screen haze and flash, plus a readout that can force a storm for testing
  const veil = document.createElement('div')
  veil.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:1;display:none'
  const badge = document.createElement('button')
  badge.type = 'button'
  badge.title = 'Toggle demo storm'
  badge.style.cssText =
    'position:absolute;left:50%;bottom:66px;transform:translateX(-50%);z-index:7;display:none;border:1px solid rgba(255,255,255,.1);border-radius:99px;padding:6px 12px;background:rgba(8,12,20,.78);color:#cbd5e1;font:500 11px "Inter",system-ui,sans-serif;cursor:pointer;white-space:nowrap'
  let demo = false
  badge.onclick = () => (demo = !demo)
  map.getContainer().append(veil, badge)

  const live = { here: 0, low: 0, mid: 0, high: 0, rain: 0, code: 0, windE: 0, windN: 0, ok: false }
  let fetched = { at: 0, lat: 0, lon: 0, level: 0 }
  let abort: AbortController | undefined

  async function load(lat: number, lon: number, altM: number) {
    const i = HEIGHTS.reduce((best, m, k) => (Math.abs(m - altM) < Math.abs(HEIGHTS[best] - altM) ? k : best), 0)
    const now = Date.now()
    const moved = Math.abs(lat - fetched.lat) + Math.abs(lon - fetched.lon)
    if (now - fetched.at < 15_000 || (moved < 0.3 && LEVELS[i] === fetched.level && now - fetched.at < 300_000)) return
    if (moved > 2) live.ok = false // another flight
    fetched = { at: now, lat, lon, level: LEVELS[i] }
    abort?.abort()
    abort = new AbortController()
    const ws = `wind_speed_${LEVELS[i]}hPa`
    const wd = `wind_direction_${LEVELS[i]}hPa`
    try {
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&wind_speed_unit=ms` +
          `&current=cloud_cover_${LEVELS[i]}hPa,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation,weather_code,${ws},${wd}`,
        { signal: abort.signal },
      )
      if (!res.ok) return void (fetched.level = 0) // retry soon
      const c = ((await res.json()) as { current?: Record<string, number> }).current
      if (!c) return
      const to = (((c[wd] ?? 0) + 180) * Math.PI) / 180
      Object.assign(live, {
        here: (c[`cloud_cover_${LEVELS[i]}hPa`] ?? 0) / 100,
        low: (c.cloud_cover_low ?? 0) / 100, mid: (c.cloud_cover_mid ?? 0) / 100, high: (c.cloud_cover_high ?? 0) / 100,
        rain: c.precipitation ?? 0, code: c.weather_code ?? 0, windE: (c[ws] ?? 0) * Math.sin(to), windN: (c[ws] ?? 0) * Math.cos(to), ok: true,
      })
    } catch {
      fetched.level = 0 // keep the last report and retry soon
    }
  }

  const shake = { pitch: 0, roll: 0, yaw: 0 }
  const travel = new THREE.Vector3()
  const placed = new THREE.Matrix4()
  const nearTravel = new THREE.Vector3()
  let dense = 0 // cloud at the aircraft, eased so it builds and clears gradually
  const fall = new THREE.Vector3()
  let last = performance.now()
  let strikeAt = 0
  let nextStrike = 0
  let flash = 0

  function hide() {
    group.visible = false
    veil.style.display = badge.style.display = 'none'
    shake.pitch = shake.roll = shake.yaw = flash = flashU.value = 0
  }

  return {
    group,
    shake,
    get flash() {
      return flash
    },
    hide,
    /** Call before drawing the scene. */
    prerender(r: THREE.WebGLRenderer, mainMatrix: ArrayLike<number>) {
      if (!group.visible || !volume.quad.visible) return
      const m = new THREE.Matrix4().fromArray(mainMatrix as number[]).multiply(placed)
      volume.render(r, m, map.getCanvas().width, map.getCanvas().height)
    },
    update(s: StormState) {
      const now = performance.now()
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (!s.show) return hide()
      void load(s.lat, s.lon, s.altM)
      const thunder = demo || (live.ok && live.code >= 95)
      const precip = demo ? 8 : live.ok ? live.rain : 0
      const cover = demo ? [0.9, 0.6, 0.3, 1] : [live.low, live.mid, live.high, thunder ? 1 : 0].map((v) => (live.ok || v === 1 ? v : 0))
      const windE = demo ? 25 : live.windE
      const windN = demo ? 10 : live.windN
      const half = s.cameraM * 1.1

      // ground speed already includes the wind, so clouds (which drift with it) pass at the difference
      const h = (s.headingDeg * Math.PI) / 180
      const ve = s.gsKt * 0.514444 * Math.sin(h) - windE
      const vn = s.gsKt * 0.514444 * Math.cos(h) - windN
      travel.x = (travel.x + (ve * dt * TIMELAPSE) / (2 * half)) % 1
      travel.z = (travel.z - (vn * dt * TIMELAPSE) / (2 * half)) % 1

      // how much cloud is at this height: the model's value for the flight level, or a layer we are in
      let target = demo ? 0.9 : live.ok ? live.here : 0
      LAYERS.slice(0, 3).forEach(([base, top], i) => {
        if (s.altM > base - 200 && s.altM < top + 200) target = Math.max(target, cover[i])
      })
      dense += (target - dense) * Math.min(1, dt * 0.8)
      const thickness = Math.max(0, Math.min(1, (dense - 0.3) / 0.6)) // only real amounts of cloud make wisps
      const patchy = 0.75 + 0.25 * Math.sin(now / 1300) * Math.sin(now / 3100)
      nearTravel.x = (nearTravel.x + (ve * dt * 2) / (0.9 * s.cameraM)) % 1
      nearTravel.z = (nearTravel.z - (vn * dt * 2) / (0.9 * s.cameraM)) % 1

      const inside = thickness
      const u3 = volume.uniforms
      u3.cover.value.set(cover[0], cover[1], cover[2], cover[3])
      volume.quad.visible = Math.max(...cover) > 0.02 // clear sky: skip the ray-march
      u3.alt.value = s.altM
      u3.time.value = now / 1000
      u3.drift.value.x += ve * dt * 3
      u3.drift.value.z -= vn * dt * 3
      // sun position for the time being shown, so dusk and night look right
      const date = new Date(clock.now())
      const doy = (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86_400_000
      const rad = Math.PI / 180
      const dec = -23.44 * rad * Math.cos((2 * Math.PI * (doy + 10)) / 365)
      const ha = (date.getUTCHours() + date.getUTCMinutes() / 60 + s.lon / 15 - 12) * 15 * rad
      const lat = s.lat * rad
      const el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha))
      const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(ha))
      u3.sun.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el))
      clouds.forEach(({ mesh, geo, mat, max }, i) => {
        const [base, top, , size] = LAYERS[i]
        const near = i === 4
        geo.instanceCount = Math.round(max * (near ? thickness : 0)) // the layers are now ray-marched
        mesh.visible = geo.instanceCount > 0
        const u = mat.uniforms
        u.travel.value.copy(near ? nearTravel : travel)
        u.half_.value = near ? s.cameraM * 0.45 : half
        u.base.value = near ? -s.cameraM * 0.18 : base
        u.thick.value = near ? s.cameraM * 0.36 : top - base
        u.alt.value = near ? 0 : s.altM
        u.churn.value = now / 1000
        u.size.value = s.cameraM * size
        u.alpha.value = near ? 0.4 * patchy : i === 2 ? 0.3 : 0.55
      })

      // precipitation: rain low down, ice streaks in cloud above the freezing level
      const wet = s.altM < 5000 ? Math.min(1, precip / 5) : thunder ? inside * 0.45 : 0
      rain.visible = wet > 0.01
      rainGeo.instanceCount = Math.round(drops * wet)
      const box = s.cameraM * 0.6
      // motion of the drops as seen from the aircraft: east, up, south
      fall.set(-ve, s.altM < 5000 ? -90 : -20, vn).normalize()
      const u = rainMat.uniforms
      u.dir.value.copy(fall)
      u.travel.value.addScaledVector(fall, dt * 0.9)
      u.half_.value = box
      u.len.value = box * 0.07

      if (thunder && now > nextStrike) {
        nextStrike = now + 2500 + Math.random() * 6000
        strikeAt = now
        const p = boltGeo.getAttribute('position') as THREE.BufferAttribute
        let x = (Math.random() - 0.5) * half
        let z = (Math.random() - 0.5) * half
        for (let i = 0; i < p.count; i++) {
          p.setXYZ(i, x, 6000 - (i / (p.count - 1)) * 6000 - s.altM, z)
          x += (Math.random() - 0.5) * s.cameraM * 0.07
          z += (Math.random() - 0.5) * s.cameraM * 0.07
        }
        p.needsUpdate = true
      }
      const age = now - strikeAt
      flash = age < 400 ? Math.max(0, 1 - age / 400) * (age > 90 && age < 160 ? 0.15 : 1) : 0
      bolt.visible = age < 220
      boltMat.opacity = flash
      flashU.value = volume.uniforms.flash.value = flash

      // turbulence: strongest inside a storm, mild in ordinary cloud
      const rough = CALM || s.altM < 100 ? 0 : thunder ? 0.35 + 0.65 * inside : inside * 0.2
      const t = now / 1000
      shake.pitch = rough * 0.035 * (Math.sin(t * 7.3) * 0.6 + Math.sin(t * 13.1) * 0.4)
      shake.roll = rough * 0.09 * (Math.sin(t * 3.1) * 0.7 + Math.sin(t * 8.7) * 0.3)
      shake.yaw = rough * 0.015 * Math.sin(t * 5.3)

      group.matrix.copy(s.place)
      placed.copy(s.place).premultiply(new THREE.Matrix4().makeTranslation(s.origin.x, s.origin.y, s.origin.z))
      group.matrixWorldNeedsUpdate = true
      group.visible = true

      const fog = inside * (thunder ? 0.32 : 0.22) * patchy
      const bright = CALM ? 0 : flash * 0.3
      veil.style.display = 'block'
      veil.style.background = bright > 0.02 ? `rgba(215,228,255,${bright})` : `rgba(${thunder ? '40,48,66' : '190,202,220'},${fog})`
      badge.style.display = 'block'
      const what = thunder ? 'Thunderstorm' : precip > 0.1 ? (s.altM > 5000 ? 'Rain below' : 'Precipitation') : inside > 0.4 ? 'In cloud' : 'No storm here'
      const wind = Math.round(Math.hypot(windE, windN) * 1.94384)
      const text = demo ? 'Demo storm · tap to stop' : live.ok ? `${what} · wind ${wind} kt · tap for demo` : 'Loading weather… · tap for demo'
      if (badge.textContent !== text) badge.textContent = text
    },
    dispose() {
      abort?.abort()
      for (const c of clouds) {
        c.geo.dispose()
        c.mat.dispose()
      }
      for (const x of [rainGeo, rainMat, boltGeo, boltMat]) x.dispose()
      volume.dispose()
      group.clear()
      group.removeFromParent()
      veil.remove()
      badge.remove()
    },
  }
}
