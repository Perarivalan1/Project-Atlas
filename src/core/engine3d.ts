// One Three.js renderer per map, shared by every custom layer.
import * as THREE from 'three'
import type { CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl'

const engines = new WeakMap<MapLibreMap, { renderer: THREE.WebGLRenderer; users: number }>()
const offset = new THREE.Matrix4()

/** Display choices shared by the 3D layers and the Layers dock. */
export const options = { altitudeLines: true }

export function acquireRenderer(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
  let e = engines.get(map)
  if (!e) {
    const renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext })
    renderer.autoClear = false
    engines.set(map, (e = { renderer, users: 0 }))
  }
  e.users++
  return e.renderer
}

export function releaseRenderer(map: MapLibreMap) {
  const e = engines.get(map)
  if (!e || --e.users > 0) return
  e.renderer.dispose()
  engines.delete(map)
}

export function drawScene(r: THREE.WebGLRenderer, map: MapLibreMap, args: CustomRenderMethodInput, origin: THREE.Vector3, scene: THREE.Scene, camera: THREE.Camera) {
  camera.projectionMatrix
    .fromArray(args.defaultProjectionData.mainMatrix as unknown as number[])
    .multiply(offset.makeTranslation(origin.x, origin.y, origin.z))
  r.resetState()
  r.setViewport(0, 0, map.getCanvas().width, map.getCanvas().height)
  r.clearDepth()
  r.render(scene, camera)
}
