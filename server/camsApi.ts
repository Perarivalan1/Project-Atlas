// Public webcams near a railway station or airport, from Windy's Webcams API. The key stays on the server.
// These are cameras their owners publish. Station and airport security CCTV is not public and is never used.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Cam } from '../src/camTypes.ts'

const RADIUS_KM = 10
const CACHE_MS = 5 * 60_000 // free-tier image links expire after 10 minutes
const MAX_CACHED = 300

interface WindyCam {
  title?: string
  status?: string
  lastUpdatedOn?: string
  location?: { latitude?: number; longitude?: number }
  images?: { current?: { preview?: string; thumbnail?: string } }
  player?: { live?: unknown; day?: unknown }
  urls?: { detail?: string }
}

const https = (v: unknown) => (typeof v === 'string' && v.startsWith('https://') ? v : undefined)

export function toCams(list: WindyCam[], lat: number, lon: number): Cam[] {
  return list.flatMap((w) => {
    const image = https(w.images?.current?.preview) ?? https(w.images?.current?.thumbnail)
    const page = https(w.urls?.detail)
    if (w.status === 'inactive' || !image || !page) return []
    const { latitude, longitude } = w.location ?? {}
    const km =
      typeof latitude === 'number' && typeof longitude === 'number'
        ? Math.round(111.2 * Math.hypot(latitude - lat, (longitude - lon) * Math.cos((lat * Math.PI) / 180)) * 10) / 10
        : undefined
    return [{ title: String(w.title ?? 'Webcam').slice(0, 100), image, page, updated: w.lastUpdatedOn, km, live: https(w.player?.live) }]
  }).sort((a, b) => (a.km ?? 99) - (b.km ?? 99))
}

export function createCamsHandler(env: Record<string, string | undefined>) {
  const key = env.WINDY_WEBCAMS_KEY?.trim()
  const cache = new Map<string, { at: number; cams: Cam[] }>()

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const send = (status: number, body: object) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const read = (name: string, max: number) => {
      const raw = url.searchParams.get(name)
      const n = Number(raw)
      return raw && Number.isFinite(n) && Math.abs(n) <= max ? n : undefined
    }
    const lat = read('lat', 90)
    const lon = read('lon', 180)
    if (req.method !== 'GET' || lat === undefined || lon === undefined) return send(400, { error: 'Bad request' })
    if (!key) return send(200, { available: false, reason: 'Cameras are off: the server has no WINDY_WEBCAMS_KEY.' })

    const id = `${lat.toFixed(2)},${lon.toFixed(2)}`
    const hit = cache.get(id)
    if (hit && Date.now() - hit.at < CACHE_MS) return send(200, { available: true, cams: hit.cams })
    try {
      const upstream = await fetch(
        `https://api.windy.com/webcams/api/v3/webcams?nearby=${id},${RADIUS_KM}&include=images,location,player,urls&limit=6`,
        { headers: { 'x-windy-api-key': key }, signal: AbortSignal.timeout(10_000) },
      )
      if (!upstream.ok) return send(200, { available: false, reason: `Camera service error (${upstream.status}).` })
      const cams = toCams(((await upstream.json()) as { webcams?: WindyCam[] }).webcams ?? [], lat, lon)
      if (cache.size >= MAX_CACHED) cache.clear()
      cache.set(id, { at: Date.now(), cams })
      send(200, { available: true, cams })
    } catch {
      send(200, { available: false, reason: 'Camera service did not answer.' })
    }
  }
}
