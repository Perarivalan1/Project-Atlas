// Snaps one station-to-station hop to the real rails from OpenStreetMap (Overpass API).
// Used only for the selected train; if it fails the straight hop is kept.
import { distKm, lengthKm, makeLine, type LngLat } from './sim'

const ENDPOINT = 'https://overpass-api.de/api/interpreter'

interface Way {
  type: string
  nodes: number[]
  geometry: Array<{ lat: number; lon: number }>
}

/** Shortest route along the ways between the rail nodes nearest to `a` and `b`. */
export function routeOnRails(ways: Way[], a: LngLat, b: LngLat): LngLat[] | null {
  const at = new Map<number, LngLat>()
  const next = new Map<number, Array<[number, number]>>()
  const link = (x: number, y: number, d: number) => (next.get(x) ?? next.set(x, []).get(x)!).push([y, d])
  for (const w of ways) {
    w.nodes.forEach((id, i) => {
      at.set(id, [w.geometry[i].lon, w.geometry[i].lat])
      if (!i) return
      const prev = w.nodes[i - 1]
      const d = distKm(at.get(prev)!, at.get(id)!)
      link(prev, id, d)
      link(id, prev, d)
    })
  }
  const near = (p: LngLat) => [...at].map(([id, q]) => [id, distKm(p, q)] as const).filter(([, d]) => d < 1.5).sort((x, y) => x[1] - y[1])
  const starts = near(a).slice(0, 12)
  const goals = new Set(near(b).slice(0, 12).map(([id]) => id))
  if (!starts.length || !goals.size) return null

  const best = new Map<number, number>()
  const from = new Map<number, number>()
  const heap: Array<[number, number]> = []
  const push = (item: [number, number]) => {
    heap.push(item)
    let i = heap.length - 1
    while (i > 0) {
      const up = (i - 1) >> 1
      if (heap[up][0] <= heap[i][0]) break
      ;[heap[up], heap[i]] = [heap[i], heap[up]]
      i = up
    }
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ; ) {
        let c = 2 * i + 1
        if (c >= heap.length) break
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++
        if (heap[i][0] <= heap[c][0]) break
        ;[heap[c], heap[i]] = [heap[i], heap[c]]
        i = c
      }
    }
    return top
  }
  // a station can sit beside several tracks, so start from all of them with a small penalty
  for (const [id, d] of starts) {
    best.set(id, d * 3)
    push([d * 3, id])
  }
  while (heap.length) {
    const [cost, node] = pop()
    if (cost > best.get(node)!) continue
    if (goals.has(node)) {
      const path: LngLat[] = [at.get(node)!]
      for (let n = from.get(node); n !== undefined; n = from.get(n)) path.push(at.get(n)!)
      path.reverse()
      const length = lengthKm(makeLine(path))
      return path.length > 1 && length < distKm(a, b) * 1.5 + 1 && length > distKm(a, b) * 0.7 ? path : null
    }
    for (const [to, d] of next.get(node) ?? []) {
      if (cost + d < (best.get(to) ?? Infinity)) {
        best.set(to, cost + d)
        from.set(to, node)
        push([cost + d, to])
      }
    }
  }
  return null
}

const cache = new Map<string, Promise<LngLat[] | null>>()
let queue: Promise<unknown> = Promise.resolve()
let blockedUntil = 0

export function snapHop(a: LngLat, b: LngLat): Promise<LngLat[] | null> {
  const key = `${a}|${b}`
  let hit = cache.get(key)
  if (hit) return hit
  if (distKm(a, b) > 40 || Date.now() < blockedUntil) return Promise.resolve(null)
  const pad = 0.03
  const box = [Math.min(a[1], b[1]) - pad, Math.min(a[0], b[0]) - pad, Math.max(a[1], b[1]) + pad, Math.max(a[0], b[0]) + pad]
  const query = `[out:json][timeout:20];way["railway"="rail"](${box.map((v) => v.toFixed(4)).join(',')});out body geom;`
  // one request at a time: Overpass is a free shared service
  hit = queue.then(async () => {
    try {
      const res = await fetch(ENDPOINT, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(25_000) })
      if (!res.ok) throw new Error(String(res.status))
      const body = (await res.json()) as { elements: Way[] }
      return routeOnRails(body.elements.filter((e) => e.type === 'way' && e.geometry), a, b)
    } catch {
      blockedUntil = Date.now() + 60_000
      cache.delete(key)
      return null
    }
  })
  queue = hit
  cache.set(key, hit)
  return hit
}
