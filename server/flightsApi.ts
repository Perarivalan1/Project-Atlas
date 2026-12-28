// Flight-data service for ATLAS. Runs inside the Vite dev/preview server.
//
// Sources (free/community data; adsb.lol API key is optional but recommended):
//   - adsb.lol: live aircraft positions (/world). It has no worldwide call, so /world answers with
//     the area around the map centre: a circle plus a ring of six overlapping 250 nm circles.
//   - adsbdb.com: aircraft registration, type, owner and photo; route and airline for a callsign (/route)
//   - adsb.lol website data: the whole track of one aircraft (/track)
//   - aviationweather.gov: current weather report (METAR) of an airport (/metar)
//   - Wikimedia Commons: photos of a specific aircraft, found by its registration (/photos)
//
// The browser never talks to these services directly. This service keeps shared caches,
// de-duplicates simultaneous requests, remembers positions to build tracks, and backs off on errors.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { gunzipSync } from 'node:zlib'

export interface FlightsConfig {
  adsbLolUrl: string
  adsbLolApiKey?: string
  adsbdbUrl: string
  commonsUrl: string
  traceUrl: string
  metarUrl: string
  adsbFiUrl: string
  airplanesLiveUrl: string
  openskyUrl: string
  openskyTokenUrl: string
  openskyClientId?: string
  openskyClientSecret?: string
  pollMs: number // how long a snapshot stays fresh (also the browser's poll interval)
}

/** One aircraft, compact so a worldwide snapshot stays small. */
export type WorldRow = [
  hex: string,
  callsign: string,
  lat: number,
  lon: number,
  altFt: number | null,
  onGround: 0 | 1,
  gsKt: number | null,
  track: number | null,
  vrFpm: number | null,
  squawk: string | null,
  source: string | null,
  ageS: number, // seconds between the position report and the snapshot
  country: string,
]

interface Snapshot {
  time: number // snapshot time, unix seconds
  rows: WorldRow[]
  provider: string
}

export interface Airport {
  iata?: string
  icao?: string
  name: string
  city?: string
  country?: string
  lat: number
  lon: number
}

interface RouteInfo {
  flightNumber?: string
  airline?: { name: string; iata?: string; icao?: string; country?: string }
  origin: Airport
  destination: Airport
}

interface AircraftInfo {
  registration?: string
  type?: string
  icaoType?: string
  manufacturer?: string
  owner?: string
  ownerCountry?: string
  photo?: string
  photoThumb?: string
}

interface TrackInfo {
  startTime: number
  endTime: number
  points: Array<[lat: number, lon: number, time: number, altFt: number | null]>
  /** true when the first point is on the ground, i.e. the track begins at takeoff */
  takeoff: boolean
}

/** Short technical reason for a failed fetch, e.g. " (ENOTFOUND)". Error codes only, never URLs or secrets. */
function causeOf(e: unknown): string {
  const c = e instanceof Error ? (e.cause as { code?: unknown; message?: unknown } | undefined) : undefined
  const code = typeof c?.code === 'string' ? c.code : typeof c?.message === 'string' ? c.message : ''
  return /^[\w .:-]{1,60}$/.test(code) ? ` (${code})` : ''
}

type ErrorKind = 'rate_limited' | 'upstream_error' | 'timeout' | 'network' | 'invalid_response'

interface ErrorInfo {
  kind: ErrorKind
  message: string
  retryAfter?: number // seconds
}

class FlightsError extends Error {
  readonly info: ErrorInfo
  constructor(info: ErrorInfo) {
    super(info.message)
    this.info = info
  }
}

/** Back-off state of one upstream service. */
interface Guard {
  label: string
  blockedUntil: number
  blockInfo: ErrorInfo | null
  failures: number
  baseMs?: number
  maxMs?: number
}

const newGuard = (label: string): Guard => ({ label, blockedUntil: 0, blockInfo: null, failures: 0 })

const MAX_BACKOFF_MS = 15 * 60_000
// A worldwide OpenSky call costs 4 credits; at most one per 90 s is 3,840 a day, under the 4,000 allowance.
const OPENSKY_TTL_MS = 90_000
const MAX_POSITION_AGE_S = 180
const USER_AGENT = 'ATLAS-globe/1.0 (personal project; contact via GitHub)'

export function readConfig(env: Record<string, string | undefined>, _cwd: string): FlightsConfig {
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v)
    return v && Number.isFinite(n) && n > 0 ? n : fallback
  }
  const url = (v: string | undefined, fallback: string) => (v?.trim() || fallback).replace(/\/+$/, '')
  return {
    adsbLolUrl: url(env.ADSBLOL_URL, 'https://api.adsb.lol/v2'),
    adsbLolApiKey: env.ADSBLOL_API_KEY?.trim() || undefined,
    adsbdbUrl: url(env.ADSBDB_URL, 'https://api.adsbdb.com/v0'),
    commonsUrl: url(env.COMMONS_API_URL, 'https://commons.wikimedia.org/w/api.php'),
    traceUrl: url(env.ADSBLOL_TRACE_URL, 'https://globe.adsb.lol/data/traces'),
    adsbFiUrl: url(env.ADSBFI_URL, 'https://opendata.adsb.fi/api/v3'),
    airplanesLiveUrl: url(env.AIRPLANESLIVE_URL, 'https://api.airplanes.live/v2'),
    openskyUrl: url(env.OPENSKY_URL, 'https://opensky-network.org/api'),
    openskyTokenUrl: url(env.OPENSKY_TOKEN_URL, 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'),
    openskyClientId: env.OPENSKY_CLIENT_ID?.trim() || undefined,
    openskyClientSecret: env.OPENSKY_CLIENT_SECRET?.trim() || undefined,
    metarUrl: url(env.METAR_URL, 'https://aviationweather.gov/api/data/metar'),
    // Keep the browser and shared snapshot cache on a 60-second refresh by default.
    pollMs: Math.max(10, num(env.FLIGHTS_POLL_SECONDS, 60)) * 1000,
  }
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim().slice(0, max)
  return t || null
}

const round = (v: number, places = 0) => Math.round(v * 10 ** places) / 10 ** places

/** Converts one aircraft from the adsb.lol (ADSBExchange v2 style) API. */
function toRowLol(v: unknown, snapshotTime: number): WorldRow | null {
  if (typeof v !== 'object' || v === null) return null
  const a = v as Record<string, unknown>
  const hex = typeof a.hex === 'string' ? a.hex.toLowerCase() : ''
  const lat = num(a.lat)
  const lon = num(a.lon)
  if (!/^[0-9a-f]{6}$/.test(hex) || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  const ground = a.alt_baro === 'ground'
  const alt = num(a.alt_baro) ?? num(a.alt_geom)
  const gs = num(a.gs)
  const track = num(a.track) ?? num(a.true_heading)
  const vr = num(a.baro_rate) ?? num(a.geom_rate)
  const type = typeof a.type === 'string' ? a.type : ''
  const src = type.startsWith('adsb') || type.startsWith('adsr') ? 'ADS-B' : type.startsWith('mlat') ? 'MLAT' : type.startsWith('tisb') ? 'TIS-B' : null
  const age = num(a.seen_pos) ?? num(a.seen) ?? 0
  void snapshotTime
  return [
    hex,
    text(a.flight, 8) ?? '',
    round(lat, 4),
    round(lon, 4),
    ground || alt === null ? null : round(alt),
    ground ? 1 : 0,
    gs === null ? null : round(gs),
    track === null ? null : round(track),
    vr === null ? null : round(vr),
    text(a.squawk, 4),
    src,
    Math.max(0, Math.round(age)),
    '',
  ]
}

/** Point `nm` nautical miles from (lat, lon) along bearing `deg`. */
function offsetNm(lat: number, lon: number, deg: number, nm: number): [number, number] {
  const d = nm / 3440.065
  const b = (deg * Math.PI) / 180
  const p1 = (lat * Math.PI) / 180
  const l1 = (lon * Math.PI) / 180
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b))
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
  return [(p2 * 180) / Math.PI, ((((l2 * 180) / Math.PI) + 540) % 360) - 180]
}

function toAirport(v: unknown): Airport | null {
  if (typeof v !== 'object' || v === null) return null
  const a = v as Record<string, unknown>
  const lat = num(a.latitude)
  const lon = num(a.longitude)
  const name = text(a.name, 80)
  if (!name || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  const out: Airport = { name, lat, lon }
  const iata = text(a.iata_code, 3)
  const icao = text(a.icao_code, 4)
  const city = text(a.municipality, 60)
  const country = text(a.country_name, 60)
  if (iata) out.iata = iata
  if (icao) out.icao = icao
  if (city) out.city = city
  if (country) out.country = country
  return out
}

function toRoute(body: unknown): RouteInfo | null {
  const fr = (body as { response?: { flightroute?: Record<string, unknown> } } | null)?.response?.flightroute
  if (!fr) return null
  const origin = toAirport(fr.origin)
  const destination = toAirport(fr.destination)
  if (!origin || !destination) return null
  const out: RouteInfo = { origin, destination }
  const flightNumber = text(fr.callsign_iata, 8)
  if (flightNumber) out.flightNumber = flightNumber
  const al = fr.airline as Record<string, unknown> | null | undefined
  const airlineName = text(al?.name, 60)
  if (al && airlineName) {
    out.airline = { name: airlineName }
    const iata = text(al.iata, 3)
    const icao = text(al.icao, 4)
    const country = text(al.country, 60)
    if (iata) out.airline.iata = iata
    if (icao) out.airline.icao = icao
    if (country) out.airline.country = country
  }
  return out
}

const httpsUrl = (v: unknown): string | undefined => {
  const t = text(v, 300)
  return t && /^https:\/\//.test(t) ? t : undefined
}

function toAircraft(body: unknown): AircraftInfo | null {
  const a = (body as { response?: { aircraft?: Record<string, unknown> } } | null)?.response?.aircraft
  if (!a) return null
  const out: AircraftInfo = {}
  const set = <K extends keyof AircraftInfo>(k: K, v: AircraftInfo[K] | null | undefined) => {
    if (v) out[k] = v
  }
  set('registration', text(a.registration, 12))
  set('type', text(a.type, 60))
  set('icaoType', text(a.icao_type, 8))
  set('manufacturer', text(a.manufacturer, 40))
  set('owner', text(a.registered_owner, 80))
  set('ownerCountry', text(a.registered_owner_country_name, 60))
  set('photo', httpsUrl(a.url_photo))
  set('photoThumb', httpsUrl(a.url_photo_thumbnail))
  return Object.keys(out).length > 0 ? out : null
}

function parseRetryAfter(res: Response): number | undefined {
  const value = res.headers.get('x-rate-limit-retry-after-seconds') ?? res.headers.get('retry-after')
  if (!value) return undefined
  const secs = Number(value)
  if (Number.isFinite(secs)) return Math.max(1, Math.ceil(secs))
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(1, Math.ceil((date - Date.now()) / 1000)) : undefined
}

export function createFlightsHandler(cfg: FlightsConfig) {
  // Live positions: back off briefly (15 s, doubling to 2 min) so one rate-limit hit never means long silence
  const lol = { ...newGuard('adsb.lol'), baseMs: 15_000, maxMs: 120_000 }
  // Backup for live positions, used alongside adsb.lol. Same data format.
  const fi = { ...newGuard('adsb.fi'), baseMs: 15_000, maxMs: 120_000 }
  const aLive = { ...newGuard('airplanes.live'), baseMs: 15_000, maxMs: 120_000 }
  const osky = { ...newGuard('OpenSky'), baseMs: 30_000, maxMs: 300_000 }
  const worldGuard = newGuard('flights') // never blocks: the providers have their own guards
  const adsbdb = newGuard('adsbdb')
  const commons = newGuard('Wikimedia Commons')
  const traces = newGuard('adsb.lol traces')
  const weather = newGuard('aviationweather.gov')
  const cache = new Map<string, { at: number; value: unknown }>()
  const inflight = new Map<string, Promise<{ at: number; value: unknown }>>()
  let lastOkAt = 0
  let lastError: (ErrorInfo & { at: number }) | null = null

  function fail(g: Guard, info: ErrorInfo, backoff: boolean): never {
    if (g === lol) lastError = { ...info, at: Date.now() }
    if (backoff) {
      g.failures++
      const wait = Math.min(g.maxMs ?? MAX_BACKOFF_MS, (g.baseMs ?? 30_000) * 2 ** (g.failures - 1))
      g.blockedUntil = Date.now() + Math.max(wait, (info.retryAfter ?? 0) * 1000)
      g.blockInfo = { ...info, retryAfter: Math.ceil((g.blockedUntil - Date.now()) / 1000) }
    }
    throw new FlightsError(info)
  }

  const succeed = (g: Guard) => {
    // A success must not lift a block set by a request that failed at the same time
    if (g.blockedUntil > Date.now()) return
    g.failures = 0
    g.blockInfo = null
    if (g === lol || g === fi) lastOkAt = Date.now()
    if (g === lol) lastError = null
  }

  // ---- own position recorder ----
  // Every world snapshot is also remembered here, so a plane's track grows for as long as this
  // server runs. A plane seen on the ground starts a fresh track, so that track begins at takeoff.
  const rec = new Map<string, { last: number; pts: Array<[number, number, number, number | null]>; takeoff: boolean }>()
  const REC_MAX_POINTS = 400
  const REC_KEEP_S = 3 * 3600

  function record(time: number, rows: WorldRow[]) {
    for (const r of rows) {
      const t = time - r[11]
      let e = rec.get(r[0])
      if (r[5] === 1) {
        rec.set(r[0], { last: t, pts: [[round(r[2], 4), round(r[3], 4), t, 0]], takeoff: true })
        continue
      }
      if (!e) rec.set(r[0], (e = { last: t, pts: [], takeoff: false }))
      const prev = e.pts[e.pts.length - 1]
      if (prev && t <= prev[2]) continue
      e.pts.push([round(r[2], 4), round(r[3], 4), t, r[4]])
      e.last = t
      if (e.pts.length > REC_MAX_POINTS) {
        e.pts.splice(0, e.pts.length - REC_MAX_POINTS)
        e.takeoff = false
      }
    }
    for (const [hex, e] of rec) if (time - e.last > REC_KEEP_S) rec.delete(hex)
  }

  function recorded(hex: string): TrackInfo | null {
    const e = rec.get(hex)
    if (!e || e.pts.length < 2) return null
    return { startTime: e.pts[0][2], endTime: e.pts[e.pts.length - 1][2], points: e.pts.map((p) => [p[0], p[1], p[2], p[3]]), takeoff: e.takeoff }
  }

  // ---- whole-flight track from the adsb.lol website data ----
  const traceUrls = (hex: string) => [
    `${cfg.traceUrl}/${hex.slice(-2)}/trace_full_${hex}.json`,
    `${cfg.traceUrl}/${hex.slice(-2)}/trace_recent_${hex}.json`,
  ]

  async function rawJson(target: string): Promise<{ status: number; body?: unknown; error?: string }> {
    try {
      const r = await fetch(target, {
        headers: {
          referer: 'https://globe.adsb.lol/',
          accept: 'application/json',
          'user-agent': USER_AGENT,
          ...(cfg.adsbLolApiKey ? { 'x-api-key': cfg.adsbLolApiKey } : {}),
        },
        signal: AbortSignal.timeout(12_000),
      })
      if (!r.ok) {
        await r.body?.cancel()
        return { status: r.status }
      }
      // trace files can arrive gzipped without saying so in the headers
      let raw = Buffer.from(await r.arrayBuffer())
      if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw)
      return { status: r.status, body: JSON.parse(raw.toString('utf8')) }
    } catch (e) {
      return { status: 0, error: causeOf(e).replace(/[() ]/g, '') || 'failed' }
    }
  }

  /** readsb trace format: { timestamp, trace: [[secondsAfterTimestamp, lat, lon, alt|'ground', ...], ...] } */
  function parseTrace(body: unknown): TrackInfo | null {
    const b = body as { timestamp?: unknown; trace?: unknown } | null
    const base = num(b?.timestamp)
    if (!b || base === null || !Array.isArray(b.trace)) return null
    type P = { t: number; lat: number; lon: number; alt: number | null; ground: boolean }
    const pts: P[] = []
    for (const row of b.trace) {
      if (!Array.isArray(row)) continue
      const dt = num(row[0])
      const lat = num(row[1])
      const lon = num(row[2])
      if (dt === null || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
      const ground = row[3] === 'ground'
      pts.push({ t: Math.round(base + dt), lat, lon, alt: ground ? 0 : num(row[3]), ground })
    }
    // The file covers the whole day. Keep only the latest flight: start at its takeoff, or after a long silence.
    let start = 0
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].t - pts[i - 1].t > 4 * 3600 || (pts[i - 1].ground && !pts[i].ground)) start = pts[i - 1].ground ? i - 1 : i
    }
    let leg = pts.slice(start)
    const firstAir = leg.findIndex((p) => !p.ground)
    if (firstAir < 0) return null
    const takeoff = leg[0].ground
    leg = leg.slice(Math.max(0, firstAir - 1))
    const step = Math.ceil(leg.length / 1200)
    const thin = step > 1 ? leg.filter((_, i) => i % step === 0 || i === leg.length - 1) : leg
    if (thin.length < 2) return null
    return {
      startTime: thin[0].t,
      endTime: thin[thin.length - 1].t,
      points: thin.map((p) => [round(p.lat, 4), round(p.lon, 4), p.t, p.alt === null ? null : round(p.alt)]),
      takeoff,
    }
  }

  async function fetchLolTrace(hex: string): Promise<TrackInfo | null> {
    for (const target of traceUrls(hex)) {
      const r = await rawJson(target)
      const track = r.body === undefined ? null : parseTrace(r.body)
      if (track) return track
    }
    return null
  }

  /**
   * adsb.lol has no worldwide call, so this covers a region: a circle at the centre plus a
   * ring of six overlapping ones (about 650 nm out). Failing circles are skipped as long as one works.
   */
  /** One adsb.lol point request. A 429 is reported to the caller instead of blocking everything at once. */
  async function lolPoint(target: string, label = 'adsb.lol'): Promise<unknown> {
    let res: Response
    try {
      res = await fetch(target, {
        headers: {
          accept: 'application/json',
          'user-agent': USER_AGENT,
          ...(cfg.adsbLolApiKey && label === 'adsb.lol' ? { 'x-api-key': cfg.adsbLolApiKey } : {}),
        },
        signal: AbortSignal.timeout(10_000),
      })
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      throw new FlightsError({ kind: timedOut ? 'timeout' : 'network', message: timedOut ? `${label} timed out` : `Could not reach ${label}` })
    }
    if (res.status === 429) {
      await res.body?.cancel()
      throw new FlightsError({
        kind: 'rate_limited',
        message: `${label} rate limit reached`,
        // Respect the provider's reset time instead of retrying while the quota is still blocked.
        retryAfter: Math.min(parseRetryAfter(res) ?? 60, 24 * 60 * 60),
      })
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new FlightsError({ kind: 'upstream_error', message: `${label} error (${res.status})` })
    }
    try {
      return await res.json()
    } catch {
      throw new FlightsError({ kind: 'invalid_response', message: `${label} sent invalid data` })
    }
  }

  interface Provider {
    name: string
    guard: Guard
    gapMs: number
    point: (la: number, lo: number) => string
  }
  const PRIMARY: Provider = { name: 'adsb.lol', guard: lol, gapMs: 300, point: (la, lo) => `${cfg.adsbLolUrl}/point/${la.toFixed(3)}/${lo.toFixed(3)}/250` }
  const AIRPLANES_LIVE: Provider = { name: 'airplanes.live', guard: aLive, gapMs: 1050, point: (la, lo) => `${cfg.airplanesLiveUrl}/point/${la.toFixed(3)}/${lo.toFixed(3)}/250` }
  // adsb.fi allows 1 request per second
  const BACKUP: Provider = { name: 'adsb.fi', guard: fi, gapMs: 1150, point: (la, lo) => `${cfg.adsbFiUrl}/lat/${la.toFixed(3)}/lon/${lo.toFixed(3)}/dist/250` }

  /** Converts OpenSky Network anonymous /states/all array into compact WorldRow entries (worldwide coverage!). */
  function toRowOpenSky(s: unknown, snapshotTime: number): WorldRow | null {
    if (!Array.isArray(s) || s.length < 12) return null
    const hex = typeof s[0] === 'string' ? s[0].toLowerCase() : ''
    const lat = num(s[6])
    const lon = num(s[5])
    if (!/^[0-9a-f]{6}$/.test(hex) || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    const ground = s[8] === true
    const baroM = num(s[7])
    const geoM = num(s[13])
    const altM = baroM ?? geoM
    const velMs = num(s[9])
    const track = num(s[10])
    const vrMs = num(s[11])
    const lastPos = num(s[3]) ?? num(s[4]) ?? snapshotTime
    const age = Math.max(0, Math.round(snapshotTime - lastPos))
    if (age > 180) return null
    return [
      hex,
      text(s[1], 8) ?? '',
      round(lat, 4),
      round(lon, 4),
      ground || altM === null ? null : round(altM * 3.28084),
      ground ? 1 : 0,
      velMs === null ? null : round(velMs * 1.94384),
      track === null ? null : round(track),
      vrMs === null ? null : round(vrMs * 196.85),
      text(s[14], 4),
      'OpenSky',
      age,
      text(s[2], 40) ?? '',
    ]
  }

  // ---- OpenSky OAuth2 (client credentials) ----
  let token: { value: string; expiresAt: number } | null = null

  /** Bearer header for OpenSky, or nothing (anonymous) when no client is configured or the login fails. */
  async function openSkyAuth(): Promise<Record<string, string>> {
    const { openskyClientId: id, openskyClientSecret: secret } = cfg
    if (!id || !secret) return {}
    if (!token || Date.now() >= token.expiresAt) {
      try {
        const r = await fetch(cfg.openskyTokenUrl, {
          method: 'POST',
          body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
          signal: AbortSignal.timeout(10_000),
        })
        const body = r.ok ? ((await r.json()) as { access_token?: unknown; expires_in?: unknown }) : null
        if (typeof body?.access_token !== 'string') {
          console.warn(`[atlas-flights] OpenSky login failed (${r.status}), using anonymous access`)
          return {}
        }
        // renew one minute early
        token = { value: body.access_token, expiresAt: Date.now() + ((num(body.expires_in) ?? 1800) - 60) * 1000 }
      } catch (e) {
        console.warn(`[atlas-flights] OpenSky login unreachable${causeOf(e)}, using anonymous access`)
        return {}
      }
    }
    return { authorization: `Bearer ${token.value}` }
  }

  /** Fetches worldwide live aircraft positions from OpenSky Network (anonymous or with an API client). */
  async function fetchOpenSkyWorld(): Promise<Snapshot> {
    let res: Response
    try {
      const auth = await openSkyAuth()
      res = await fetch(`${cfg.openskyUrl}/states/all`, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT, ...auth },
        signal: AbortSignal.timeout(12_000),
      })
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      return fail(osky, { kind: timedOut ? 'timeout' : 'network', message: 'OpenSky unreachable' }, true)
    }
    if (res.status === 401) token = null // fetch a fresh one next time
    if (res.status === 429) {
      await res.body?.cancel()
      return fail(osky, { kind: 'rate_limited', message: 'OpenSky rate limit reached', retryAfter: Math.min(parseRetryAfter(res) ?? 120, 900) }, true)
    }
    if (!res.ok) {
      await res.body?.cancel()
      return fail(osky, { kind: 'upstream_error', message: `OpenSky error (${res.status})` }, true)
    }
    const body = (await res.json()) as { time?: unknown; states?: unknown } | null
    if (!Array.isArray(body?.states)) return fail(osky, { kind: 'invalid_response', message: 'OpenSky sent invalid data' }, true)
    const time = Math.floor(num(body.time) ?? Date.now() / 1000)
    const rows: WorldRow[] = []
    for (const s of body.states) {
      const r = toRowOpenSky(s, time)
      if (r) rows.push(r)
    }
    succeed(osky)
    record(time, rows)
    return { time, rows, provider: 'OpenSky' }
  }

  /** Live positions: merges multiple free sources (adsb.lol + airplanes.live + adsb.fi + OpenSky worldwide), keeping the freshest report per aircraft. */
  async function fetchRegion(lat: number, lon: number, circles: number): Promise<Snapshot> {
    const merged = new Map<string, WorldRow>()
    const usedProviders: string[] = []
    let latestTime = Math.floor(Date.now() / 1000)
    let firstInfo: ErrorInfo | undefined

    const absorb = (snap: Snapshot) => {
      // Ages are relative to each source's own snapshot time: restate them against the shared one
      const lag = Math.max(0, latestTime - snap.time)
      let used = false
      for (const row of snap.rows) {
        const age = row[11] + lag
        if (age > MAX_POSITION_AGE_S) continue
        const r: WorldRow = [...row]
        r[11] = age
        used = true
        const existing = merged.get(r[0])
        // Always keep the freshest report (smallest ageS); prefer higher-precision ADS-B over OpenSky on ties
        if (!existing || r[11] < existing[11] || (r[11] === existing[11] && existing[10] === 'OpenSky' && r[10] !== 'OpenSky')) {
          merged.set(r[0], r)
        }
      }
      if (used) usedProviders.push(snap.provider)
    }

    const tasks: Array<Promise<Snapshot | null>> = []

    // 1. On wide/globe view, pull true worldwide live aircraft from OpenSky Network (cached for 25s)
    if (circles > 1 && osky.blockedUntil <= Date.now()) {
      tasks.push(
        cached('osky:all', OPENSKY_TTL_MS, osky, () => fetchOpenSkyWorld())
          .then((r) => r.entry.value)
          .catch(() => null),
      )
    }

    // 2. Pull high-density regional ADS-B from the first healthy provider + secondary backup in parallel when zoomed in
    const regional = async (): Promise<Snapshot | null> => {
      // When zoomed in, airplanes.live is already asked by the cross-fill below: don't call it twice
      for (const prov of circles <= 1 ? [PRIMARY, BACKUP] : [PRIMARY, AIRPLANES_LIVE, BACKUP]) {
        if (prov.guard.blockedUntil > Date.now() && prov.guard.blockInfo) {
          firstInfo ??= { ...prov.guard.blockInfo, retryAfter: Math.ceil((prov.guard.blockedUntil - Date.now()) / 1000) }
          continue
        }
        try {
          return await fetchLolRegion(lat, lon, circles, prov)
        } catch (e) {
          if (e instanceof FlightsError) firstInfo ??= e.info
        }
      }
      return null
    }
    tasks.push(regional())

    // 3. When zoomed in (single circle), also cross-fill from airplanes.live so regional accuracy & coverage are maximized
    if (circles <= 1 && aLive.blockedUntil <= Date.now()) {
      tasks.push(
        fetchLolRegion(lat, lon, 1, AIRPLANES_LIVE).catch(() => null),
      )
    }

    const results = await Promise.all(tasks)
    const snaps = results.filter((s): s is Snapshot => s !== null && s.rows.length > 0)
    latestTime = Math.max(latestTime, ...snaps.map((s) => s.time))
    snaps.forEach(absorb)

    if (!merged.size) {
      throw new FlightsError(firstInfo ?? { kind: 'upstream_error', message: 'No flight data source available' })
    }
    return {
      time: latestTime,
      rows: [...merged.values()],
      provider: [...new Set(usedProviders)].join(' + '),
    }
  }

  async function fetchLolRegion(lat: number, lon: number, circles: number, prov: Provider = PRIMARY): Promise<Snapshot> {
    const centres: Array<[number, number]> =
      circles <= 1 ? [[lat, lon]] : [[lat, lon], ...[0, 60, 120, 180, 240, 300].map((b) => offsetNm(lat, lon, b, 400))]
    // One request at a time, centre first. If the service starts refusing (rate limit), stop asking:
    // more requests would only make it worse. Whatever arrived before that is still used.
    const results: Array<PromiseSettledResult<unknown>> = []
    for (let i = 0; i < centres.length; i++) {
      if (i) await new Promise((r) => setTimeout(r, prov.gapMs))
      const [la, lo] = centres[i]
      try {
        results.push({ status: 'fulfilled', value: await lolPoint(prov.point(la, lo), prov.name) })
      } catch (e) {
        results.push({ status: 'rejected', reason: e })
        if (e instanceof FlightsError && (e.info.kind === 'rate_limited' || e.info.kind === 'network')) break
      }
    }
    const rows = new Map<string, WorldRow>()
    let ok = 0
    let firstError: unknown
    let time = Math.floor(Date.now() / 1000)
    for (const r of results) {
      if (r.status === 'rejected') {
        firstError ??= r.reason
        continue
      }
      const body = r.value as { ac?: unknown; aircraft?: unknown; now?: unknown } | null
      const list = body?.ac ?? body?.aircraft
      if (!Array.isArray(list)) continue
      ok++
      const now = num(body?.now)
      if (now !== null) time = Math.floor(now > 1e11 ? now / 1000 : now)
      for (const a of list) {
        const row = toRowLol(a, time)
        if (row && !rows.has(row[0])) rows.set(row[0], row)
      }
    }
    if (ok === 0) {
      const info = firstError instanceof FlightsError ? firstError.info : { kind: 'invalid_response' as const, message: `${prov.name} sent invalid data` }
      return fail(prov.guard, info, true)
    }
    succeed(prov.guard)
    const all = [...rows.values()]
    record(time, all)
    return { time, rows: all, provider: prov.name }
  }

  /** GET JSON from a free community API. Returns null on HTTP 404. */
  async function getJson(g: Guard, url: string): Promise<unknown> {
    let res: Response
    try {
      res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(10_000),
      })
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      return fail(
        g,
        { kind: timedOut ? 'timeout' : 'network', message: timedOut ? `${g.label} timed out` : `Could not reach ${g.label}` },
        true,
      )
    }
    if (res.status === 404) {
      await res.body?.cancel()
      succeed(g)
      return null
    }
    if (res.status === 429) {
      const retryAfter = Math.min(parseRetryAfter(res) ?? 60, 3600)
      return fail(g, { kind: 'rate_limited', message: `${g.label} rate limit reached`, retryAfter }, true)
    }
    if (!res.ok) return fail(g, { kind: 'upstream_error', message: `${g.label} error (${res.status})` }, true)
    try {
      const body = await res.json()
      succeed(g)
      return body
    } catch {
      return fail(g, { kind: 'invalid_response', message: `${g.label} sent invalid data` }, true)
    }
  }

  interface Result<T> {
    entry: { at: number; value: T }
    cached: boolean
    stale: boolean
    error?: ErrorInfo
  }

  /** Cache + de-duplication + backoff around one upstream lookup. Stale data is served when the service fails. */
  async function cached<T>(key: string, ttlMs: number, g: Guard, load: () => Promise<T>): Promise<Result<T>> {
    const now = Date.now()
    const hit = cache.get(key) as { at: number; value: T } | undefined
    if (hit && now - hit.at < ttlMs) return { entry: hit, cached: true, stale: false }

    const fallback = (info: ErrorInfo): Result<T> => {
      if (hit) return { entry: hit, cached: true, stale: true, error: info }
      throw new FlightsError(info)
    }
    if (g.blockedUntil > now && g.blockInfo) {
      return fallback({ ...g.blockInfo, retryAfter: Math.ceil((g.blockedUntil - now) / 1000) })
    }

    let pending = inflight.get(key) as Promise<{ at: number; value: T }> | undefined
    if (!pending) {
      pending = load()
        .then((value) => {
          const entry = { at: Date.now(), value }
          cache.set(key, entry)
          if (cache.size > 400) {
            const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
            if (oldest) cache.delete(oldest[0])
          }
          return entry
        })
        .finally(() => inflight.delete(key))
      inflight.set(key, pending)
    }
    try {
      return { entry: await pending, cached: false, stale: false }
    } catch (e) {
      if (e instanceof FlightsError) return fallback(e.info)
      throw e
    }
  }

  /** Free keyless backup lookup on hexdb.io when adsbdb has no record for an aircraft. */
  async function hexDbAircraft(hex: string): Promise<AircraftInfo | null> {
    try {
      const res = await fetch(`https://hexdb.io/api/v1/aircraft/${hex.toLowerCase()}`, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(6_000),
      })
      if (!res.ok) return null
      const a = (await res.json()) as Record<string, unknown> | null
      if (!a) return null
      const out: AircraftInfo = {}
      const reg = text(a.Registration, 12)
      const type = text(a.Type, 60)
      const icaoType = text(a.ICAOTypeCode, 8)
      const manufacturer = text(a.Manufacturer, 40)
      const owner = text(a.RegisteredOwners, 80)
      if (reg) out.registration = reg
      if (type) out.type = type
      if (icaoType) out.icaoType = icaoType
      if (manufacturer) out.manufacturer = manufacturer
      if (owner) out.owner = owner
      return Object.keys(out).length ? out : null
    } catch {
      return null
    }
  }

  const aircraftInfo = (hex: string) =>
    cached(`ac:${hex}`, 24 * 3600_000, adsbdb, async () => {
      const primary = toAircraft(await getJson(adsbdb, `${cfg.adsbdbUrl}/aircraft/${hex}`).catch(() => null))
      if (primary) return primary
      return hexDbAircraft(hex)
    })
  const routeInfo = (callsign: string) =>
    cached(`rt:${callsign}`, 3600_000, adsbdb, async () =>
      toRoute(await getJson(adsbdb, `${cfg.adsbdbUrl}/callsign/${callsign}`)),
    )

  // ---- photos of a specific aircraft, from Wikimedia Commons ----
  interface PhotoInfo {
    url: string
    page: string
    credit: string
    kind: 'exact' | 'similar'
  }

  const plain = (v: unknown, max: number) =>
    (typeof v === 'string' ? v : '')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)

  /** First Commons image whose file name passes `accept` (given lower-case). */
  async function commonsImage(query: string, accept: (title: string) => boolean, kind: PhotoInfo['kind']): Promise<PhotoInfo | null> {
    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      generator: 'search',
      gsrsearch: query,
      gsrnamespace: '6',
      gsrlimit: '12',
      prop: 'imageinfo',
      iiprop: 'url|extmetadata|mime',
      iiurlwidth: '640',
      iiextmetadatafilter: 'Artist|LicenseShortName',
    })
    type Page = {
      title?: string
      index?: number
      imageinfo?: Array<{ thumburl?: string; descriptionurl?: string; mime?: string; extmetadata?: Record<string, { value?: unknown }> }>
    }
    const body = (await getJson(commons, `${cfg.commonsUrl}?${params}`)) as { query?: { pages?: Page[] } } | null
    const pages = [...(body?.query?.pages ?? [])].sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
    for (const p of pages) {
      const title = text(p.title, 200)
      const info = p.imageinfo?.[0]
      const thumb = httpsUrl(info?.thumburl)
      if (!title || !info || !thumb || !/^https:\/\/upload\.wikimedia\.org\//.test(thumb)) continue
      if (!/^image\/(jpeg|png)$/.test(info.mime ?? '') || !accept(title.toLowerCase())) continue
      const artist = plain(info.extmetadata?.Artist?.value, 40)
      const licence = plain(info.extmetadata?.LicenseShortName?.value, 20)
      return {
        url: thumb,
        page: httpsUrl(info.descriptionurl) ?? 'https://commons.wikimedia.org',
        credit: [artist, licence].filter(Boolean).join(', ') || 'Wikimedia Commons',
        kind,
      }
    }
    return null
  }

  /** First Planespotters.net exact airframe photo by ICAO hex or registration (free public API, no key). */
  async function planespottersPhoto(hex: string, reg: string): Promise<PhotoInfo | null> {
    const targets: string[] = []
    if (/^[0-9a-f]{6}$/i.test(hex)) targets.push(`https://api.planespotters.net/pub/photos/hex/${hex.toLowerCase()}`)
    if (/^[A-Za-z0-9-]{3,12}$/.test(reg)) targets.push(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg.toUpperCase())}`)
    for (const target of targets) {
      try {
        const res = await fetch(target, {
          headers: { accept: 'application/json', 'user-agent': USER_AGENT },
          signal: AbortSignal.timeout(8_000),
        })
        if (!res.ok) continue
        const body = (await res.json()) as {
          photos?: Array<{
            thumbnail_large?: { src?: string }
            thumbnail?: { src?: string }
            link?: string
            photographer?: string
          }>
        } | null
        const p = body?.photos?.[0]
        const src = httpsUrl(p?.thumbnail_large?.src) ?? httpsUrl(p?.thumbnail?.src)
        if (!src) continue
        const credit = p?.photographer ? `${plain(p.photographer, 40)}, Planespotters.net` : 'Planespotters.net'
        return { url: src, page: httpsUrl(p?.link) ?? 'https://www.planespotters.net', credit, kind: 'exact' }
      } catch {
        // Fall through to the next source / Commons
      }
    }
    return null
  }

  /** Airport-Data.com free public thumbnail lookup by ICAO hex (no API key). */
  async function airportDataPhoto(hex: string): Promise<PhotoInfo | null> {
    if (!/^[0-9a-f]{6}$/i.test(hex)) return null
    try {
      const res = await fetch(`https://airport-data.com/api/ac_thumb.json?m=${hex.toLowerCase()}&n=1`, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(8_000),
      })
      if (!res.ok) return null
      const body = (await res.json()) as {
        data?: Array<{ image?: string; link?: string; photographer?: string }>
      } | null
      const p = body?.data?.[0]
      const src = typeof p?.image === 'string' && /^https?:\/\//.test(p.image) ? p.image.replace(/^http:\/\//, 'https://') : undefined
      if (!src) return null
      const credit = p?.photographer ? `${plain(p.photographer, 40)}, airport-data.com` : 'airport-data.com'
      return { url: src, page: httpsUrl(p?.link) ?? 'https://airport-data.com', credit, kind: 'exact' }
    } catch {
      return null
    }
  }

  /**
   * Photos for one aircraft from multiple free sources:
   *  1. Planespotters.net (by ICAO hex & registration)
   *  2. Airport-Data.com (by ICAO hex)
   *  3. Wikimedia Commons (exact registration -> airline + type -> aircraft type)
   */
  async function fetchPhotos(hex: string, reg: string, typeCode: string, airline: string): Promise<PhotoInfo[]> {
    const out: PhotoInfo[] = []
    const push = (p: PhotoInfo | null) => {
      if (p && !out.some((x) => x.url === p.url)) out.push(p)
    }

    const [ps, ad] = await Promise.all([planespottersPhoto(hex, reg), airportDataPhoto(hex)])
    push(ps)
    push(ad)

    const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '')
    const regNorm = norm(reg)
    if (regNorm.length >= 4 && !out.length) {
      push(await commonsImage(reg, (t) => norm(t).includes(regNorm), 'exact').catch(() => null))
    }

    const model = typeCode.toLowerCase().split(/[\s-]+/).find((w) => /\d/.test(w)) ?? ''
    const carrier = airline.toLowerCase().split(/\s+/).find((w) => w.length >= 3 && !/^(air|airlines?|airways)$/.test(w)) ?? ''
    if (model.length >= 3 && carrier && !out.length) {
      push(await commonsImage(`${airline} ${model}`, (t) => t.includes(carrier) && norm(t).includes(model), 'similar').catch(() => null))
    }
    if (model.length >= 3 && !out.length) {
      push(await commonsImage(`${typeCode} aircraft`, (t) => norm(t).includes(model), 'similar').catch(() => null))
    }
    return out
  }

  // ---- airport weather (METAR) from aviationweather.gov ----
  interface Metar {
    raw: string
    time: number | null // unix seconds
    tempC: number | null
    dewC: number | null
    windDir: number | 'VRB' | null
    windKt: number | null
    gustKt: number | null
    visibility: string | null // statute miles as reported, e.g. "10+"
    qnhHpa: number | null
    category: string | null // VFR / MVFR / IFR / LIFR
    clouds: Array<{ cover: string; baseFt: number | null }>
  }

  function toMetar(v: unknown): Metar | null {
    const m = (Array.isArray(v) ? v[0] : null) as Record<string, unknown> | null
    const raw = text(m?.rawOb, 400)
    if (!m || !raw) return null
    const dir = m.wdir === 'VRB' ? 'VRB' : num(m.wdir)
    const vis = typeof m.visib === 'string' || typeof m.visib === 'number' ? String(m.visib).slice(0, 8) : null
    const clouds = Array.isArray(m.clouds)
      ? m.clouds
          .map((c) => {
            const o = (c ?? {}) as Record<string, unknown>
            const cover = text(o.cover, 4)
            return cover ? { cover, baseFt: num(o.base) } : null
          })
          .filter((c): c is { cover: string; baseFt: number | null } => c !== null)
          .slice(0, 4)
      : []
    return {
      raw,
      time: num(m.obsTime),
      tempC: num(m.temp),
      dewC: num(m.dewp),
      windDir: dir,
      windKt: num(m.wspd),
      gustKt: num(m.wgst),
      visibility: vis,
      qnhHpa: num(m.altim),
      category: text(m.fltCat, 5),
      clouds,
    }
  }

  /** Latest weather report of one airport. Null when the airport has no weather station. */
  async function fetchMetar(icao: string): Promise<Metar | null> {
    let res: Response
    try {
      // no API key here: this is a different service
      res = await fetch(`${cfg.metarUrl}?ids=${icao}&format=json`, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(10_000),
      })
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      return fail(weather, { kind: timedOut ? 'timeout' : 'network', message: timedOut ? 'Weather service timed out' : 'Could not reach the weather service' }, true)
    }
    if (res.status === 204 || res.status === 404) {
      await res.body?.cancel()
      succeed(weather)
      return null
    }
    if (res.status === 429) {
      await res.body?.cancel()
      return fail(weather, { kind: 'rate_limited', message: 'Weather service rate limit reached', retryAfter: Math.min(parseRetryAfter(res) ?? 60, 600) }, true)
    }
    if (!res.ok) {
      await res.body?.cancel()
      return fail(weather, { kind: 'upstream_error', message: `Weather service error (${res.status})` }, true)
    }
    try {
      const body = await res.json()
      succeed(weather)
      return toMetar(body)
    } catch {
      return fail(weather, { kind: 'invalid_response', message: 'Weather service sent invalid data' }, true)
    }
  }

  function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
    res.end(JSON.stringify(body))
  }

  function sendError(res: ServerResponse, info: ErrorInfo) {
    const status = info.kind === 'rate_limited' ? 429 : info.kind === 'timeout' ? 504 : 502
    json(res, status, { error: info }, info.retryAfter ? { 'retry-after': String(info.retryAfter) } : {})
  }

  const meta = (r: Result<unknown>) => ({
    fetchedAt: r.entry.at,
    ageMs: Date.now() - r.entry.at,
    cached: r.cached,
    stale: r.stale,
    ...(r.error ? { error: r.error } : {}),
  })

  function worldBody(r: Result<Snapshot>) {
    return {
      ...meta(r),
      provider: r.entry.value.provider,
      coverage: 'region' as const,
      attribution: (() => {
        const names = r.entry.value.provider.split(' + ')
        const sources: Record<string, string> = {
          'adsb.lol': 'adsb.lol (https://adsb.lol)',
          'adsb.fi': 'adsb.fi (https://adsb.fi)',
          'airplanes.live': 'Airplanes.live (https://airplanes.live)',
          OpenSky: 'OpenSky Network (https://opensky-network.org)',
        }
        const labels = [...new Set(names.map((name) => sources[name]).filter(Boolean))]
        return labels.length ? `Flight data: ${labels.join('; ')}` : 'Flight data: community ADS-B sources'
      })(),
      time: r.entry.value.time,
      count: r.entry.value.rows.length,
      rows: r.entry.value.rows,
    }
  }

  return async function handler(req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) {
    if (req.method !== 'GET') return next()
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      if (url.pathname === '/diag') {
        // Connectivity check for deployment problems. Touches only site root pages (no API requests used)
        // and reports status, timing and error code only.
        const probe = async (name: string, target: string) => {
          const t0 = Date.now()
          try {
            const r = await fetch(target, { method: 'GET', signal: AbortSignal.timeout(9000), redirect: 'manual' })
            return [name, { ok: true, status: r.status, ms: Date.now() - t0 }] as const
          } catch (e) {
            return [name, { ok: false, ms: Date.now() - t0, error: causeOf(e).replace(/[() ]/g, '') || 'failed' }] as const
          }
        }
        const results = await Promise.all([
          probe('adsblol_api', new URL(cfg.adsbLolUrl).origin + '/'),
          probe('adsbdb', new URL(cfg.adsbdbUrl).origin + '/'),
          probe('example_com', 'https://example.com/'),
        ])
        return json(res, 200, Object.fromEntries(results))
      }

      if (url.pathname === '/status') {
        const now = Date.now()
        return json(res, 200, {
          provider: 'adsb.lol',
          pollMs: cfg.pollMs,
          apiKeyConfigured: Boolean(cfg.adsbLolApiKey),
          blockedForSeconds: lol.blockedUntil > now ? Math.ceil((lol.blockedUntil - now) / 1000) : 0,
          backupBlockedForSeconds: fi.blockedUntil > now ? Math.ceil((fi.blockedUntil - now) / 1000) : 0,
          lastOkAt: lastOkAt || null,
          lastError,
          aircraftRecorded: rec.size,
        })
      }

      if (url.pathname === '/world') {
        // Centre of the area to load, rounded so everyone looking at the same part shares one request.
        const wide = url.searchParams.get('wide') === '1'
        const grid = wide ? 5 : 1
        const qLat = Math.max(-75, Math.min(75, Math.round((Number(url.searchParams.get('lat')) || 30) / grid) * grid))
        const qLon = Math.max(-180, Math.min(180, Math.round((Number(url.searchParams.get('lon')) || 10) / grid) * grid))
        const circles = wide ? 7 : 1
        // A little shorter than the browser's poll interval, so its next request is never answered from cache.
        const r = await cached(`world:${qLat}:${qLon}:${circles}`, cfg.pollMs * 0.9, worldGuard, () => fetchRegion(qLat, qLon, circles))
        return json(res, 200, { ...worldBody(r), center: { lat: qLat, lon: qLon } })
      }

      const track = /^\/track\/([0-9a-fA-F]{6})$/.exec(url.pathname)
      if (track) {
        const hex = track[1].toLowerCase()
        const mine = recorded(hex)
        const theirs = (await cached(`tl:${hex}`, 60_000, traces, () => fetchLolTrace(hex))).entry.value
        if (theirs && mine) {
          // adsb.lol's whole track, then anything this server recorded after its last point
          const end = theirs.points[theirs.points.length - 1][2]
          const later = mine.points.filter((p) => p[2] > end)
          return json(res, 200, { source: 'adsb.lol', track: { ...theirs, endTime: Math.max(theirs.endTime, mine.endTime), points: [...theirs.points, ...later] } })
        }
        if (theirs) return json(res, 200, { source: 'adsb.lol', track: theirs })
        return json(res, 200, { source: 'recorded', track: mine })
      }

      const route = /^\/route\/([0-9a-fA-F]{6})$/.exec(url.pathname)
      if (route) {
        const hex = route[1].toLowerCase()
        const cs = (url.searchParams.get('callsign') ?? '').trim().toUpperCase()
        const [ac, rt] = await Promise.allSettled([
          aircraftInfo(hex),
          /^[A-Z0-9]{2,8}$/.test(cs) ? routeInfo(cs) : Promise.resolve(null),
        ])
        if (ac.status === 'rejected' && rt.status === 'rejected') {
          const e = ac.reason as unknown
          if (e instanceof FlightsError) return sendError(res, e.info)
          throw e
        }
        return json(res, 200, {
          aircraft: ac.status === 'fulfilled' ? (ac.value.entry.value ?? null) : null,
          route: rt.status === 'fulfilled' && rt.value ? (rt.value.entry.value ?? null) : null,
          partial: ac.status === 'rejected' || rt.status === 'rejected',
          credits: {
            route: 'Route: adsbdb.com (community data, based on the callsign)',
            aircraft: 'Aircraft: adsbdb.com, photos from airport-data.com',
          },
        })
      }

      if (url.pathname === '/photos') {
        const q = (k: string, max: number) => (url.searchParams.get(k) ?? '').trim().slice(0, max)
        const hex = q('hex', 8)
        const reg = q('reg', 12)
        const type = q('type', 30)
        const airline = q('airline', 50)
        if (!/^[0-9a-fA-F]{6}$/.test(hex) && !/^[A-Za-z0-9-]{3,12}$/.test(reg) && !(type && airline)) return json(res, 200, { photos: [] })
        const r = await cached(`ph:${hex}|${reg}|${type}|${airline}`.toLowerCase(), 7 * 86_400_000, commons, () => fetchPhotos(hex, reg, type, airline))
        return json(res, 200, { photos: r.entry.value })
      }

      if (url.pathname === '/metar') {
        const icao = (url.searchParams.get('icao') ?? '').trim().toUpperCase()
        if (!/^[A-Z0-9]{3,4}$/.test(icao)) return json(res, 400, { error: { kind: 'invalid_response', message: 'Bad airport code' } })
        const r = await cached(`wx:${icao}`, 5 * 60_000, weather, () => fetchMetar(icao))
        return json(res, 200, { metar: r.entry.value, ...(r.stale ? { stale: true } : {}) })
      }

      if (url.pathname === '/routes') {
        // Routes of up to 12 callsigns at once (for an airport's board). Each one is cached for an hour.
        const list = [...new Set((url.searchParams.get('cs') ?? '').toUpperCase().split(',').map((c) => c.trim()).filter((c) => /^[A-Z0-9]{2,8}$/.test(c)))].slice(0, 12)
        const settled = await Promise.allSettled(list.map((c) => routeInfo(c)))
        const routes: Record<string, RouteInfo | null> = {}
        let blocked: ErrorInfo | undefined
        settled.forEach((r, i) => {
          if (r.status === 'fulfilled') routes[list[i]] = r.value.entry.value
          else if (r.reason instanceof FlightsError) blocked ??= r.reason.info
        })
        if (list.length && Object.keys(routes).length === 0 && blocked) return sendError(res, blocked)
        return json(res, 200, { routes, ...(blocked ? { partial: true } : {}) })
      }

      const traceTest = /^\/trace-test\/([0-9a-fA-F]{6})$/.exec(url.pathname)
      if (traceTest) {
        // For checking deployments: which trace address answers for this aircraft
        const out = []
        for (const target of traceUrls(traceTest[1].toLowerCase())) {
          const r = await rawJson(target)
          out.push({ url: target, status: r.status, error: r.error, points: r.body === undefined ? undefined : (parseTrace(r.body)?.points.length ?? 0) })
        }
        return json(res, 200, out)
      }

      return json(res, 404, { error: { kind: 'not_found', message: 'Unknown flights endpoint' } })
    } catch (e) {
      if (e instanceof FlightsError) return sendError(res, e.info)
      console.error('[atlas-flights]', e)
      return json(res, 500, { error: { kind: 'upstream_error', message: 'Flight service error' } })
    }
  }
}

export function flightsPlugin(env: Record<string, string | undefined>, cwd: string): Plugin {
  const handler = createFlightsHandler(readConfig(env, cwd))
  return {
    name: 'atlas-flights',
    configureServer(server) {
      server.middlewares.use('/api/flights', handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/flights', handler)
    },
  }
}
