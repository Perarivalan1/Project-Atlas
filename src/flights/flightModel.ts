// Shared loader for the 3D aircraft model in public/models/a320.glb.
// Loads the GLB once, normalises it to match the app's convention (centred at the origin,
// 9 units long, nose towards -Z, +Y up), and builds merged vertex-coloured geometries for instancing.
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const MODEL_BASE = `${import.meta.env.BASE_URL}models/`
const DEFAULT_MODEL_URL = `${MODEL_BASE}a320.glb`
const TARGET_LENGTH = 9

export interface AircraftModelQuery {
  icaoType?: string
  airlineIcao?: string
  callsign?: string
}

/** Brand livery accent colours keyed by 3-letter ICAO operator prefix. */
const LIVERY_ACCENTS: Record<string, number> = {
  IGO: 0x0b4ea2, // IndiGo
  AIC: 0xc8102e, // Air India
  UAE: 0xc59b27, // Emirates
  QTR: 0x5c0632, // Qatar Airways
  ETD: 0xb9975b, // Etihad
  DLH: 0x05164d, // Lufthansa
  BAW: 0x075aaa, // British Airways
  AFR: 0x002157, // Air France
  KLM: 0x00a1de, // KLM
  SIA: 0x00205b, // Singapore Airlines
  CPA: 0x006564, // Cathay Pacific
  THY: 0xc8102e, // Turkish Airlines
  DAL: 0x003366, // Delta
  UAL: 0x002244, // United
  AAL: 0x0078d2, // American
  SWA: 0x304cb2, // Southwest
  RYR: 0x073590, // Ryanair
  EZY: 0xff6600, // easyJet
  ANA: 0x13448f, // ANA
  JAL: 0xcc0000, // Japan Airlines
  QFA: 0xe40000, // Qantas
  SEJ: 0xdc2626, // SpiceJet
  AKJ: 0xf97316, // Akasa Air
  VTI: 0x5b21b6, // Vistara
  AXB: 0xea580c, // Air India Express
  AXM: 0xe11d48, // AirAsia
}

export function liveryColorFor(q?: AircraftModelQuery): number | undefined {
  const code = (q?.airlineIcao || q?.callsign?.slice(0, 3) || '').toUpperCase().replace(/[^A-Z]/g, '')
  return LIVERY_ACCENTS[code]
}

export interface FleetGeometries {
  /** Lighter version of a320.glb (vertex-clustered) for rendering hundreds or thousands of instances smoothly. */
  simple: THREE.BufferGeometry
  /** High-detail merged version of a320.glb for zoomed-in close-ups. */
  detail: THREE.BufferGeometry
}

interface RawPart {
  geo: THREE.BufferGeometry
  color: THREE.Color
}

const modelCache = new Map<string, Promise<THREE.Group>>()
const missingModels = new Set<string>()
let cachedParts: Promise<RawPart[]> | undefined
let cachedFleet: Promise<FleetGeometries> | undefined

/** Compressed models store small integers; transforming those in place would clip them, so widen to floats. */
function toFloats(geo: THREE.BufferGeometry) {
  for (const [name, a] of Object.entries(geo.attributes)) {
    if (a.array instanceof Float32Array && !(a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) continue
    const out = new Float32Array(a.count * a.itemSize)
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k)
    geo.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize))
  }
}

/** Loads and normalises a GLB model once. Returns a template group that callers should clone. */
function loadNormalizedGlb(url: string): Promise<THREE.Group> {
  const existing = modelCache.get(url)
  if (existing) return existing
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder) // a320.glb is meshopt-compressed
  const promise = loader.loadAsync(url).then((gltf) => {
    const raw = gltf.scene
    raw.updateMatrixWorld(true)
    raw.traverse((obj) => {
      if (obj instanceof THREE.Mesh) toFloats(obj.geometry)
    })

    const box = new THREE.Box3().setFromObject(raw)
    const size = new THREE.Vector3()
    const center = new THREE.Vector3()
    box.getSize(size)
    box.getCenter(center)

    // In a320.glb the fuselage runs along Z with the nose pointing +Z; rotate 180° around Y so nose faces -Z.
    // Center X/Z at the bounding-box midpoint, and Y at the fuselage centerline (~34% above the gear bottom)
    // so the fuselage sits directly on the flight path line instead of floating off the tail/gear midpoint.
    const length = Math.max(size.z, size.x, 1e-4)
    const scale = TARGET_LENGTH / length
    const fuselageY = box.min.y + size.y * 0.34

    raw.position.set(-center.x, -fuselageY, -center.z)
    raw.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.side = THREE.DoubleSide
          // Slightly lift matte dark parts and give a crisp aircraft skin sheen
          if (m.roughness > 0.85 && m.metalness < 0.1) m.roughness = 0.58
          if (m.metalness < 0.05) m.metalness = 0.08
          // sharp textures at a slant: every texture the model uses, up to what the GPU allows
          for (const tex of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap, m.emissiveMap]) {
            if (!tex) continue
            tex.anisotropy = 16
            tex.generateMipmaps = true
            tex.needsUpdate = true
          }
        }
      }
    })

    const pivot = new THREE.Group()
    pivot.rotation.y = Math.PI
    pivot.scale.setScalar(scale)
    pivot.add(raw)

    const root = new THREE.Group()
    root.add(pivot)
    root.updateMatrixWorld(true)
    return root
  })
  modelCache.set(url, promise)
  return promise
}

/** Loads the default normalised /models/a320.glb model. */
export function loadAircraftModel(): Promise<THREE.Group> {
  return loadNormalizedGlb(DEFAULT_MODEL_URL)
}

/**
 * Resolves the best available 3D model for an aircraft type and airline:
 *   1. /models/{type}-{airline}.glb (e.g. a320-igo.glb)
 *   2. /models/{type}.glb           (e.g. b738.glb)
 *   3. /models/a320.glb             (default fallback)
 * If a matching airline livery colour is known, applies subtle accent tinting to a cloned instance.
 */
export async function loadAircraftModelFor(query?: AircraftModelQuery): Promise<THREE.Group> {
  const type = query?.icaoType?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? ''
  const airline = (query?.airlineIcao || query?.callsign?.slice(0, 3) || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const candidates: string[] = []
  if (type && airline) candidates.push(`${MODEL_BASE}${type}-${airline}.glb`)
  if (type && type !== 'a320') candidates.push(`${MODEL_BASE}${type}.glb`)
  candidates.push(DEFAULT_MODEL_URL)

  let template: THREE.Group | undefined
  for (const url of candidates) {
    if (missingModels.has(url)) continue
    try {
      template = await loadNormalizedGlb(url)
      break
    } catch {
      modelCache.delete(url)
      if (url !== DEFAULT_MODEL_URL) missingModels.add(url)
    }
  }
  template ??= await loadAircraftModel()
  const instance = template.clone(true)

  const accent = liveryColorFor(query)
  if (accent !== undefined) {
    const tint = new THREE.Color(accent)
    instance.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !(obj.material instanceof THREE.MeshStandardMaterial)) return
      const name = obj.material.name || ''
      if (/^\*(90|36)$|tail|livery/i.test(name)) {
        const cloned = obj.material.clone()
        cloned.color.copy(tint)
        obj.material = cloned
      }
    })
  }
  return instance
}

/** Extracts world-space normalised geometry parts and base colours from the loaded model. */
function loadParts(): Promise<RawPart[]> {
  if (cachedParts) return cachedParts
  cachedParts = loadAircraftModel().then((root) => {
    const parts: RawPart[] = []
    root.updateMatrixWorld(true)
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return
      const srcGeo = obj.geometry as THREE.BufferGeometry
      if (!srcGeo.attributes.position) return

      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material
      const baseColor =
        mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshBasicMaterial
          ? mat.color.clone()
          : new THREE.Color(0xf4f7fa)

      const geo = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone()
      geo.applyMatrix4(obj.matrixWorld)
      if (!geo.attributes.normal) geo.computeVertexNormals()

      // Keep only position and normal so mergeGeometries works across heterogeneous glTF primitives.
      for (const key of Object.keys(geo.attributes)) {
        if (key !== 'position' && key !== 'normal') geo.deleteAttribute(key)
      }
      parts.push({ geo, color: baseColor })
    })
    return parts
  })
  return cachedParts
}

/** Merges parts into a single vertex-coloured BufferGeometry with baked top-down shading. */
function buildMerged(parts: RawPart[], cellSize: number): THREE.BufferGeometry {
  const out: THREE.BufferGeometry[] = []
  const tmpColor = new THREE.Color()

  for (const { geo, color } of parts) {
    const pos = geo.attributes.position
    const norm = geo.attributes.normal

    if (cellSize > 0) {
      // Fast vertex-grid clustering: skip triangles collapsed to a single grid cell at zoomed-out distances.
      const triCount = Math.floor(pos.count / 3)
      const keptPos: number[] = []
      const keptNorm: number[] = []
      const keptCol: number[] = []

      for (let t = 0; t < triCount; t++) {
        const i0 = t * 3
        const i1 = i0 + 1
        const i2 = i0 + 2

        const x0 = Math.round(pos.getX(i0) / cellSize)
        const y0 = Math.round(pos.getY(i0) / cellSize)
        const z0 = Math.round(pos.getZ(i0) / cellSize)
        const x1 = Math.round(pos.getX(i1) / cellSize)
        const y1 = Math.round(pos.getY(i1) / cellSize)
        const z1 = Math.round(pos.getZ(i1) / cellSize)
        const x2 = Math.round(pos.getX(i2) / cellSize)
        const y2 = Math.round(pos.getY(i2) / cellSize)
        const z2 = Math.round(pos.getZ(i2) / cellSize)

        if ((x0 === x1 && y0 === y1 && z0 === z1) || (x1 === x2 && y1 === y2 && z1 === z2) || (x2 === x0 && y2 === y0 && z2 === z0)) {
          continue
        }

        for (const i of [i0, i1, i2]) {
          keptPos.push(pos.getX(i), pos.getY(i), pos.getZ(i))
          const nx = norm.getX(i)
          const ny = norm.getY(i)
          const nz = norm.getZ(i)
          keptNorm.push(nx, ny, nz)
          const shade = 0.72 + 0.28 * Math.max(0, ny)
          tmpColor.copy(color).multiplyScalar(shade)
          keptCol.push(tmpColor.r, tmpColor.g, tmpColor.b)
        }
      }

      if (!keptPos.length) continue
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(keptPos, 3))
      g.setAttribute('normal', new THREE.Float32BufferAttribute(keptNorm, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(keptCol, 3))
      out.push(g)
    } else {
      const g = geo.clone()
      const cols = new Float32Array(pos.count * 3)
      for (let i = 0; i < pos.count; i++) {
        const shade = 0.72 + 0.28 * Math.max(0, norm.getY(i))
        tmpColor.copy(color).multiplyScalar(shade)
        cols[i * 3] = tmpColor.r
        cols[i * 3 + 1] = tmpColor.g
        cols[i * 3 + 2] = tmpColor.b
      }
      g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3))
      out.push(g)
    }
  }

  const merged = mergeGeometries(out, false)
  for (const g of out) g.dispose()
  if (!merged) throw new Error('Failed to merge aircraft model geometries')
  return merged
}

/** Builds cached instancing geometries from a320.glb. */
export function loadFleetGeometries(): Promise<FleetGeometries> {
  if (cachedFleet) return cachedFleet
  cachedFleet = loadParts().then((parts) => ({
    // In 9-unit space (~4.2 m per unit), 0.14 ≈ 0.6 m cell size (~5k tris) and 0.04 ≈ 0.17 m (~24k tris)
    simple: buildMerged(parts, 0.14),
    detail: buildMerged(parts, 0.04),
  }))
  return cachedFleet
}
