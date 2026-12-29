// Delay and last reported position for one selected train from RailRadar (optional). The key stays on the server.
import type { IncomingMessage, ServerResponse } from 'node:http'

const CACHE_MS = 5 * 60_000 // each miss spends one request of the monthly quota
const MONTHLY_CAP = 480 // the free plan allows 500
const DAILY_CAP = 40 // so one busy (or hostile) day cannot spend the whole month

interface Report {
  isLive?: boolean
  delayMinutes?: number
  lastUpdatedAt?: string
  currentLocation?: { stationCode?: string; status?: string; distanceFromLastStationKm?: number; speedKmh?: number }
}

/** The reported place, as a station and the distance run since it. */
export function positionOf(d: Report) {
  const at = d.currentLocation
  if (!at?.stationCode || typeof at.distanceFromLastStationKm !== 'number') return undefined
  return {
    code: at.stationCode,
    km: Math.max(0, at.distanceFromLastStationKm),
    atStation: at.status === 'at-station',
    speedKmh: typeof at.speedKmh === 'number' ? at.speedKmh : undefined,
  }
}

export function createTrainsHandler(env: Record<string, string | undefined>) {
  const key = env.RAILRADAR_API_KEY?.trim()
  const cache = new Map<string, { at: number; body: object }>()
  let month = ''
  let day = ''
  let usedToday = 0
  let used = 0 // resets if the server restarts; RailRadar enforces the real quota

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const send = (status: number, body: object) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const match = /^\/live\/(\d{5})$/.exec(url.pathname)
    const date = url.searchParams.get('date') ?? ''
    if (req.method !== 'GET' || !match || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(404, { error: 'Not found' })
    if (!key) return send(200, { available: false, reason: 'Live delay is off (no RailRadar key on the server).' })

    const id = `${match[1]}|${date}`
    const hit = cache.get(id)
    if (hit && Date.now() - hit.at < CACHE_MS) return send(200, hit.body)
    const thisMonth = new Date().toISOString().slice(0, 7)
    if (thisMonth !== month) {
      month = thisMonth
      used = 0
    }
    const today = new Date().toISOString().slice(0, 10)
    if (today !== day) {
      day = today
      usedToday = 0
    }
    if (usedToday >= DAILY_CAP) return send(200, { available: false, reason: 'Live delay limit for today is reached.' })
    if (used >= MONTHLY_CAP) return send(200, { available: false, reason: 'Live delay quota for this month is used up.' })
    used++
    usedToday++

    let body: object = { available: false, reason: 'No live report for this train right now.' }
    try {
      const upstream = await fetch(`https://api.railradar.in/v1/trains/${match[1]}/live?date=${date}&haltsOnly=true`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(12_000),
      })
      const json = (await upstream.json()) as { data?: Report }
      const d = json.data
      if (upstream.ok && d?.isLive && typeof d.delayMinutes === 'number') {
        body = { available: true, delayMin: d.delayMinutes, updatedAt: d.lastUpdatedAt, position: positionOf(d) }
      }
    } catch {
      body = { available: false, reason: 'Live delay service did not answer.' }
    }
    if (cache.size > 500) cache.clear()
    cache.set(id, { at: Date.now(), body })
    send(200, body)
  }
}
