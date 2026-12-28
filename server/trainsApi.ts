// Delay and last reported position for one selected train from RailRadar (optional). The key stays on the server.
import type { IncomingMessage, ServerResponse } from 'node:http'

const CACHE_MS = 3 * 60_000 // each miss spends one request of the monthly quota
const MONTHLY_CAP = 480 // leave headroom below the provider's 500-request free plan

interface Report {
  isLive?: boolean
  delayMinutes?: number
  lastUpdatedAt?: string
  currentLocation?: { stationCode?: string; status?: string; distanceFromLastStationKm?: number; speedKmh?: number }
}

/** The reported place, as a station and the distance run since it. */
export function positionOf(d: Report) {
  const at = d.currentLocation
  if (!at?.stationCode || typeof at.distanceFromLastStationKm !== 'number' || !Number.isFinite(at.distanceFromLastStationKm)) return undefined
  return {
    code: at.stationCode,
    km: Math.max(0, at.distanceFromLastStationKm),
    atStation: at.status === 'at-station',
    speedKmh: typeof at.speedKmh === 'number' && Number.isFinite(at.speedKmh) ? Math.max(0, at.speedKmh) : undefined,
  }
}

function validDate(value: string): boolean {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function createTrainsHandler(env: Record<string, string | undefined>) {
  const key = env.RAILRADAR_API_KEY?.trim()
  const cache = new Map<string, { at: number; body: object }>()
  let month = ''
  let used = 0 // provider also enforces its quota; this local guard is best-effort across restarts/instances

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const send = (status: number, body: object) => {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }

    const match = /^\\/live\\/(\\d{5})$/.exec(url.pathname)
    const date = url.searchParams.get('date') ?? ''
    if (req.method !== 'GET' || !match || !validDate(date)) return send(400, { error: 'A valid train number and YYYY-MM-DD date are required.' })
    if (!key) return send(200, { available: false, reason: 'Live delay is off (no RailRadar key on the server).' })

    const id = `${match[1]}|${date}`
    const hit = cache.get(id)
    if (hit && Date.now() - hit.at < CACHE_MS) return send(200, hit.body)

    const thisMonth = new Date().toISOString().slice(0, 7)
    if (thisMonth !== month) {
      month = thisMonth
      used = 0
    }
    if (used >= MONTHLY_CAP) return send(200, { available: false, reason: 'Live delay quota for this month is used up.' })
    used++

    let body: object = { available: false, reason: 'No live report for this train right now.' }
    try {
      const upstream = await fetch(`https://api.railradar.in/v1/trains/${match[1]}/live?date=${encodeURIComponent(date)}&haltsOnly=true`, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      })

      if (!upstream.ok) {
        await upstream.body?.cancel()
        body = { available: false, reason: upstream.status === 429 ? 'Live delay provider rate limit reached.' : 'Live delay service is temporarily unavailable.' }
      } else {
        const json: unknown = await upstream.json()
        const d = (json as { data?: Report } | null)?.data
        if (d?.isLive && typeof d.delayMinutes === 'number' && Number.isFinite(d.delayMinutes)) {
          body = {
            available: true,
            delayMin: d.delayMinutes,
            ...(typeof d.lastUpdatedAt === 'string' ? { updatedAt: d.lastUpdatedAt } : {}),
            ...(positionOf(d) ? { position: positionOf(d) } : {}),
          }
        }
      }
    } catch {
      // Includes timeouts, network failures, and malformed/non-JSON upstream responses.
      body = { available: false, reason: 'Live delay service did not return a valid response.' }
    }

    if (cache.size > 500) cache.clear()
    cache.set(id, { at: Date.now(), body })
    send(200, body)
  }
}
