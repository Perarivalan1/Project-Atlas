// Ray-marched clouds: layered cover, storm towers, rain shafts, sunlight and lightning. Drawn at reduced resolution.
import * as THREE from 'three'

const PHONE = window.matchMedia('(pointer: coarse)').matches
const SCALE = PHONE ? 0.35 : 0.5

const VS = `out vec2 vNdc; void main(){ vNdc = position.xy; gl_Position = vec4(position.xy, 0., 1.); }`
const FS = `
precision highp sampler3D;
uniform sampler3D noise; uniform mat4 inv; uniform vec4 cover; uniform vec3 sun, drift; uniform float alt, flash, time;
in vec2 vNdc; out vec4 outColor;
float fbm(vec3 p){ return texture(noise, p).r*.55 + texture(noise, p*2.7).r*.3 + texture(noise, p*7.3).r*.15; }
float band(float h, float a, float b){ return smoothstep(a, a+(b-a)*.25, h) * (1.-smoothstep(b-(b-a)*.4, b, h)); }
float density(vec3 p){
  float h = p.y + alt;
  vec3 q = p + drift;
  float n = fbm(q / vec3(21000., 9000., 21000.) + vec3(0., time*.002, 0.));
  float d = 0.;
  d = max(d, band(h,700.,2400.) * smoothstep(0., .18, n - (.78 - cover.x*.5)));
  d = max(d, band(h,3200.,5600.) * smoothstep(0., .22, n - (.78 - cover.y*.48)) * .7);
  d = max(d, band(h,8000.,10500.) * smoothstep(0., .3, fbm(q/vec3(60000.,4000.,14000.)) - (.75 - cover.z*.42)) * .18);
  if (cover.w > 0.) {
    float cell = texture(noise, vec3(q.x, 0., q.z) / 90000.).r;
    float anvil = smoothstep(8500., 11000., h) * .1;
    float core = smoothstep(0., .1, cell + anvil - .6 + (n - .5)*.5);
    d = max(d, core * band(h,900.,12500.) * 1.4);
    float shaft = texture(noise, vec3(q.x, h*.05, q.z) / 2500.).r;
    if (h < 1000.) d = max(d, smoothstep(.63, .75, cell) * shaft * .12); // rain under the cell
  }
  return d;
}
void main(){
  vec4 a = inv * vec4(vNdc, -1., 1.), b = inv * vec4(vNdc, 1., 1.);
  vec3 ro = a.xyz / a.w, rd = normalize(b.xyz / b.w - ro);
  float lo = -alt + 20., hi = 12500. - alt;
  float t0 = 0., t1 = 90000.;
  if (abs(rd.y) > 1e-4) {
    float u = (lo - ro.y)/rd.y, v = (hi - ro.y)/rd.y;
    t0 = max(t0, min(u,v)); t1 = min(t1, max(u,v));
  }
  if (t1 <= t0) discard;
  float day = smoothstep(-.1, .2, sun.y);
  vec3 sunCol = mix(vec3(1.,.55,.3), vec3(1.,.97,.92), smoothstep(0., .35, sun.y)) * day;
  vec3 amb = mix(vec3(.05,.07,.12), vec3(.45,.55,.72), day);
  float jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233))) * 43758.5453);
  float span = t1 - t0, T = 1.;
  vec3 col = vec3(0.);
  for (int i = 0; i < STEPS; i++) {
    float s = (float(i) + jit) / float(STEPS);
    float t = t0 + span * s * s;                       // finer steps close to the camera
    float len = span * 2. * max(s, .01) / float(STEPS);
    vec3 p = ro + rd*t;
    float d = density(p);
    if (d < .01) continue;
    float shadow = exp(-(density(p + sun*350.)*1.4 + density(p + sun*1200.)*1.8));
    vec3 c = amb * (.5 + .5*clamp((p.y + alt)/9000., 0., 1.)) + sunCol * shadow * (.75 + .5*pow(max(dot(rd,sun),0.),6.));
    c += flash * cover.w * vec3(.7,.75,1.) * texture(noise, (p+drift)/14000.).r * 1.6;
    float k = 1. - exp(-d * len * .0028);
    float haze = exp(-t / 70000.);
    col += T * k * c * haze;
    T *= 1. - k * haze;
    if (T < .03) break;
  }
  outColor = vec4(col, 1. - T);
}`

export function createCloudVolume() {
  const N = 48
  const tex = new THREE.Data3DTexture(Uint8Array.from({ length: N ** 3 }, () => Math.random() * 256), N, N, N)
  tex.format = THREE.RedFormat
  tex.minFilter = tex.magFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping
  tex.unpackAlignment = 1
  tex.needsUpdate = true
  const uniforms = {
    noise: { value: tex }, inv: { value: new THREE.Matrix4() }, cover: { value: new THREE.Vector4() }, sun: { value: new THREE.Vector3(0, 1, 0) },
    drift: { value: new THREE.Vector3() }, alt: { value: 0 }, flash: { value: 0 }, time: { value: 0 },
  }
  const march = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, defines: { STEPS: PHONE ? 32 : 56 }, uniforms, vertexShader: VS, fragmentShader: FS, blending: THREE.NoBlending, depthTest: false, depthWrite: false })
  const geo = new THREE.PlaneGeometry(2, 2)
  const scene = new THREE.Scene()
  const marchMesh = new THREE.Mesh(geo, march)
  marchMesh.frustumCulled = false
  scene.add(marchMesh)
  const target = new THREE.WebGLRenderTarget(2, 2, { depthBuffer: false })
  // lays the result over the map, before the aircraft is drawn
  const copy = new THREE.ShaderMaterial({
    uniforms: { map: { value: target.texture } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ gl_FragColor = texture2D(map, vUv); }',
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, depthTest: false, depthWrite: false,
  })
  const quad = new THREE.Mesh(geo, copy)
  quad.renderOrder = -0.5
  quad.frustumCulled = false
  const camera = new THREE.Camera()
  const clear = new THREE.Color()

  return {
    quad,
    uniforms,
    /** viewProjection maps local metres (east, up, south) to clip space. */
    render(r: THREE.WebGLRenderer, viewProjection: THREE.Matrix4, width: number, height: number) {
      const w = Math.max(2, Math.round(width * SCALE))
      const h = Math.max(2, Math.round(height * SCALE))
      if (target.width !== w || target.height !== h) target.setSize(w, h)
      uniforms.inv.value.copy(viewProjection).invert()
      r.resetState()
      r.getClearColor(clear)
      const alpha = r.getClearAlpha()
      r.setRenderTarget(target)
      r.setClearColor(0x000000, 0)
      r.clear()
      r.render(scene, camera)
      r.setRenderTarget(null)
      r.setClearColor(clear, alpha)
    },
    dispose() {
      for (const x of [geo, march, copy, target, tex]) x.dispose()
    },
  }
}
