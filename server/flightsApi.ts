// Flight-data service for ATLAS. Runs inside the Vite dev/preview server.
//
// Sources (all free):
//   - The OpenSky Network: worldwide positions (/world) and the flown track of one aircraft (/track)
//   - adsbdb.com: aircraft registration, type, owner and photo; route and airline for a callsign (/route)
//   - Wikipedia: a representative photo of an aircraft type (/type-photo)
//
// The browser never talks to these services directly. This service keeps shared caches,
// de-duplicates simultaneous requests, tracks the OpenSky credit budget and backs off on errors.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'

export interface FlightsConfig {
  statesUrl: string
  tracksUrl: string
  tokenUrl: string
  adsbdbUrl: string
  wikipediaUrl: string
  clientId: string | undefined
  clientSecret: string | undefined
  pollMs: number // how long a worldwide snapshot stays fresh (also the browser's poll interval)
  dailyCredits: number // hard cap on OpenSky credits spent per 24 h window
  timeoutMs: number
  usageFile: string | undefined // persists the credit counter across restarts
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
  time: number // OpenSky snapshot time, unix seconds
  rows: WorldRow[]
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
  points: Array<[lat: number, lon: number, time: number]>
  /** true when the first point is on the ground, i.e. the track begins at takeoff */
  takeoff: boolean
}

/** Short technical reason for a failed fetch, e.g. " (ENOTFOUND)". Error codes only, never URLs or secrets. */
function causeOf(e: unknown): string {
  const c = e instanceof Error ? (e.cause as { code?: unknown; message?: unknown } | undefined) : undefined
  const code = typeof c?.code === 'string' ? c.code : typeof c?.message === 'string' ? c.message : ''
  return /^[\w .:-]{1,60}$/.test(code) ? ` (${code})` : ''
}

type ErrorKind = 'rate_limited' | 'budget' | 'forbidden' | 'upstream_error' | 'timeout' | 'network' | 'invalid_response'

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
}

const newGuard = (label: string): Guard => ({ label, blockedUntil: 0, blockInfo: null, failures: 0 })

const CREDITS_PER_WORLD_REQUEST = 4 // OpenSky charges 4 credits for an unfiltered global request
const CREDITS_PER_TRACK_REQUEST = 4 // the tracks cost is not documented; counted conservatively
const MAX_BACKOFF_MS = 15 * 60_000
const DAY_MS = 86_400_000
const MAX_TRACK_POINTS = 400
const SOURCES = ['ADS-B', 'ASTERIX', 'MLAT', 'FLARM']
const USER_AGENT = 'ATLAS-globe/1.0 (personal project; contact via GitHub)'

export function readConfig(env: Record<string, string | undefined>, cwd: string): FlightsConfig {
  const clientId = env.OPENSKY_CLIENT_ID?.trim() || undefined
  const clientSecret = env.OPENSKY_CLIENT_SECRET?.trim() || undefined
  const authenticated = clientId !== undefined && clientSecret !== undefined
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v)
    return v && Number.isFinite(n) && n > 0 ? n : fallback
  }
  const url = (v: string | undefined, fallback: string) => (v?.trim() || fallback).replace(/\/+$/, '')
  return {
    statesUrl: url(env.OPENSKY_STATES_URL, 'https://opensky-network.org/api/states/all'),
    tracksUrl: url(env.OPENSKY_TRACKS_URL, 'https://opensky-network.org/api/tracks'),
    tokenUrl: url(
      env.OPENSKY_TOKEN_URL,
      'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token',
    ),
    adsbdbUrl: url(env.ADSBDB_URL, 'https://api.adsbdb.com/v0'),
    wikipediaUrl: url(env.WIKIPEDIA_API_URL, 'https://en.wikipedia.org/w/api.php'),
    clientId,
    clientSecret,
    // Free limits: 400 credits/day anonymous, 4000 with an account (4 credits per worldwide request).
    pollMs: Math.max(60, num(env.FLIGHTS_POLL_SECONDS, authenticated ? 100 : 300)) * 1000,
    dailyCredits: num(env.OPENSKY_DAILY_CREDITS, authenticated ? 4000 : 400),
    timeoutMs: num(env.FLIGHTS_TIMEOUT_SECONDS, 30) * 1000,
    usageFile: join(cwd, 'node_modules', '.cache', 'atlas-flights-usage.json'),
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

/** Converts one OpenSky state vector. Returns null when it has no usable position. */
function toRow(s: unknown, snapshotTime: number): WorldRow | null {
  if (!Array.isArray(s)) return null
  const hex = typeof s[0] === 'string' ? s[0].toLowerCase() : ''
  const lon = num(s[5])
  const lat = num(s[6])
  const at = num(s[3]) ?? num(s[4])
  if (!/^[0-9a-f]{6}$/.test(hex) || lon === null || lat === null || at === null) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  const alt = num(s[7]) ?? num(s[13])
  const gs = num(s[9])
  const track = num(s[10])
  const vr = num(s[11])
  const src = num(s[16])
  return [
    hex,
    text(s[1], 8) ?? '',
    round(lat, 4),
    round(lon, 4),
    alt === null ? null : round(alt * 3.28084), // m -> ft
    s[8] === true ? 1 : 0,
    gs === null ? null : round(gs * 1.943844), // m/s -> kt
    track === null ? null : round(track),
    vr === null ? null : round(vr * 196.8504), // m/s -> ft/min
    text(s[14], 4),
    src !== null && src >= 0 && src < SOURCES.length ? SOURCES[src] : null,
    Math.max(0, Math.round(snapshotTime - at)),
    text(s[2], 40) ?? '',
  ]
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

function toTrack(body: unknown): TrackInfo | null {
  const b = body as { startTime?: unknown; endTime?: unknown; path?: unknown } | null
  if (!b || !Array.isArray(b.path)) return null
  const pts: Array<[number, number, number]> = []
  let takeoff = false
  for (const p of b.path) {
    if (!Array.isArray(p)) continue
    const t = num(p[0])
    const lat = num(p[1])
    const lon = num(p[2])
    if (t === null || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    if (pts.length === 0) takeoff = p[5] === true
    pts.push([round(lat, 4), round(lon, 4), t])
  }
  if (pts.length === 0) return null
  const step = Math.ceil(pts.length / MAX_TRACK_POINTS)
  const thin = step > 1 ? pts.filter((_, i) => i % step === 0 || i === pts.length - 1) : pts
  return { startTime: num(b.startTime) ?? thin[0][2], endTime: num(b.endTime) ?? thin[thin.length - 1][2], points: thin, takeoff }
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
  const authenticated = cfg.clientId !== undefined && cfg.clientSecret !== undefined
  const sky = newGuard('OpenSky')
  const adsbdb = newGuard('adsbdb')
  const wiki = newGuard('Wikipedia')
  const cache = new Map<string, { at: number; value: unknown }>()
  const inflight = new Map<string, Promise<{ at: number; value: unknown }>>()
  let token: { value: string; expiresAt: number } | undefined
  let lastOkAt = 0
  let lastError: (ErrorInfo & { at: number }) | null = null
  let remaining: number | undefined // only set when OpenSky reports it
  let usage = loadUsage()

  function loadUsage(): { bucket: number; credits: number } {
    const bucket = Math.floor(Date.now() / DAY_MS)
    try {
      const saved = JSON.parse(readFileSync(cfg.usageFile ?? '', 'utf8')) as { bucket?: number; credits?: number }
      if (saved.bucket === bucket && typeof saved.credits === 'number') return { bucket, credits: saved.credits }
    } catch {
      // no saved counter yet
    }
    return { bucket, credits: 0 }
  }

  function creditsUsed() {
    const bucket = Math.floor(Date.now() / DAY_MS)
    if (bucket !== usage.bucket) usage = { bucket, credits: 0 }
    return usage.credits
  }

  function spend(credits: number) {
    creditsUsed()
    usage.credits += credits
    if (!cfg.usageFile) return
    try {
      mkdirSync(dirname(cfg.usageFile), { recursive: true })
      writeFileSync(cfg.usageFile, JSON.stringify(usage))
    } catch {
      // the counter still works in memory
    }
  }

  function fail(g: Guard, info: ErrorInfo, backoff: boolean): never {
    if (g === sky) lastError = { ...info, at: Date.now() }
    if (backoff) {
      g.failures++
      const wait = Math.min(MAX_BACKOFF_MS, 30_000 * 2 ** (g.failures - 1))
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
    if (g === sky) {
      lastOkAt = Date.now()
      lastError = null
    }
  }

  function budgetExhausted(): never {
    const retryAfter = Math.ceil(((usage.bucket + 1) * DAY_MS - Date.now()) / 1000)
    const info: ErrorInfo = { kind: 'budget', message: 'Daily OpenSky credit limit reached', retryAfter }
    sky.blockedUntil = Date.now() + retryAfter * 1000
    sky.blockInfo = info
    return fail(sky, info, false)
  }

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt - 30_000 > Date.now()) return token.value
    let res: Response
    try {
      res = await fetch(cfg.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: cfg.clientId ?? '',
          client_secret: cfg.clientSecret ?? '',
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      })
    } catch (e) {
      return fail(sky, { kind: 'network', message: `Could not reach OpenSky sign-in${causeOf(e)}` }, true)
    }
    if (!res.ok) {
      return fail(sky, { kind: 'forbidden', message: 'OpenSky sign-in failed. Check the client id and secret' }, true)
    }
    const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null
    if (typeof body?.access_token !== 'string') {
      return fail(sky, { kind: 'invalid_response', message: 'OpenSky sign-in sent invalid data' }, true)
    }
    const seconds = typeof body.expires_in === 'number' ? body.expires_in : 1800
    token = { value: body.access_token, expiresAt: Date.now() + seconds * 1000 }
    return token.value
  }

  /** One request to OpenSky: budget, sign-in, error mapping. Returns null for HTTP 404 when allowed. */
  async function skyRequest(url: string, credits: number, allow404: boolean): Promise<Response | null> {
    if (creditsUsed() + credits > cfg.dailyCredits) budgetExhausted()
    if (remaining !== undefined && remaining < credits) budgetExhausted()

    const headers: Record<string, string> = { accept: 'application/json' }
    if (authenticated) headers.authorization = `Bearer ${await accessToken()}`

    spend(credits)
    let res: Response
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(cfg.timeoutMs) })
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      return fail(
        sky,
        { kind: timedOut ? 'timeout' : 'network', message: timedOut ? 'OpenSky request timed out' : `Could not reach OpenSky${causeOf(e)}` },
        true,
      )
    }

    if (res.headers.has('x-rate-limit-remaining')) {
      const n = Number(res.headers.get('x-rate-limit-remaining'))
      if (Number.isFinite(n)) remaining = n
    }
    if (res.status === 429) {
      const retryAfter = Math.min(parseRetryAfter(res) ?? 60, 86_400)
      return fail(sky, { kind: 'rate_limited', message: 'OpenSky rate limit reached', retryAfter }, true)
    }
    if (res.status === 401) {
      token = undefined
      return fail(sky, { kind: 'forbidden', message: 'OpenSky rejected the credentials (401)' }, true)
    }
    if (res.status === 403) return fail(sky, { kind: 'forbidden', message: 'OpenSky refused the request (403)' }, true)
    if (res.status === 404 && allow404) {
      await res.body?.cancel()
      succeed(sky)
      return null
    }
    if (!res.ok) return fail(sky, { kind: 'upstream_error', message: `OpenSky error (${res.status})` }, true)
    return res
  }

  // ---- own position recorder ----
  // Every world snapshot is also remembered here, so a plane's track grows for as long as this
  // server runs. A plane seen on the ground starts a fresh track, so that track begins at takeoff.
  const rec = new Map<string, { last: number; pts: Array<[number, number, number]>; takeoff: boolean }>()
  const REC_MAX_POINTS = 400
  const REC_KEEP_S = 3 * 3600

  function record(time: number, rows: WorldRow[]) {
    for (const r of rows) {
      const t = time - r[11]
      let e = rec.get(r[0])
      if (r[5] === 1) {
        rec.set(r[0], { last: t, pts: [[round(r[2], 4), round(r[3], 4), t]], takeoff: true })
        continue
      }
      if (!e) rec.set(r[0], (e = { last: t, pts: [], takeoff: false }))
      const prev = e.pts[e.pts.length - 1]
      if (prev && t <= prev[2]) continue
      e.pts.push([round(r[2], 4), round(r[3], 4), t])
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
    return { startTime: e.pts[0][2], endTime: e.pts[e.pts.length - 1][2], points: e.pts.map((p) => [p[0], p[1], p[2]] as [number, number, number]), takeoff: e.takeoff }
  }

  async function fetchWorld(): Promise<Snapshot> {
    const res = (await skyRequest(cfg.statesUrl, CREDITS_PER_WORLD_REQUEST, false)) as Response
    let body: { time?: unknown; states?: unknown } | null
    try {
      body = (await res.json()) as { time?: unknown; states?: unknown } | null
    } catch {
      return fail(sky, { kind: 'invalid_response', message: 'OpenSky sent invalid data' }, true)
    }
    const time = num(body?.time)
    // `states` is null when OpenSky has nothing to report
    if (time === null || (body?.states !== null && !Array.isArray(body?.states))) {
      return fail(sky, { kind: 'invalid_response', message: 'OpenSky sent invalid data' }, true)
    }
    const rows = ((body?.states as unknown[] | null) ?? []).map((s) => toRow(s, time)).filter((r): r is WorldRow => r !== null)
    succeed(sky)
    record(time, rows)
    return { time, rows }
  }

  async function fetchTrack(hex: string): Promise<TrackInfo | null> {
    const res = await skyRequest(`${cfg.tracksUrl}?icao24=${hex}&time=0`, CREDITS_PER_TRACK_REQUEST, true)
    if (!res) return null
    let body: unknown
    try {
      body = await res.json()
    } catch {
      return fail(sky, { kind: 'invalid_response', message: 'OpenSky sent invalid track data' }, true)
    }
    succeed(sky)
    return toTrack(body)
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

  const aircraftInfo = (hex: string) =>
    cached(`ac:${hex}`, 24 * 3600_000, adsbdb, async () =>
      toAircraft(await getJson(adsbdb, `${cfg.adsbdbUrl}/aircraft/${hex}`)),
    )
  const routeInfo = (callsign: string) =>
    cached(`rt:${callsign}`, 3600_000, adsbdb, async () =>
      toRoute(await getJson(adsbdb, `${cfg.adsbdbUrl}/callsign/${callsign}`)),
    )

  /** Lead image of the best-matching Wikipedia article whose title passes `accept`. */
  async function wikiLeadImage(
    query: string,
    accept: (title: string) => boolean,
  ): Promise<{ url: string; title: string; page: string } | null> {
    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      generator: 'search',
      gsrsearch: query,
      gsrnamespace: '0',
      gsrlimit: '5',
      prop: 'pageimages',
      piprop: 'thumbnail',
      pithumbsize: '640',
    })
    const body = (await getJson(wiki, `${cfg.wikipediaUrl}?${params}`)) as {
      query?: { pages?: Array<{ title?: string; index?: number; thumbnail?: { source?: string } }> }
    } | null
    const pages = [...(body?.query?.pages ?? [])].sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
    for (const p of pages) {
      const title = text(p.title, 120)
      const src = text(p.thumbnail?.source, 400)
      if (!title || !src || !/^https:\/\/upload\.wikimedia\.org\//.test(src)) continue
      if (accept(title.toLowerCase())) {
        return { url: src, title, page: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` }
      }
    }
    return null
  }

  /**
   * Representative photo of an aircraft TYPE (e.g. "Airbus A320"), used when no photo of the
   * individual airframe exists. The panel labels it as not being this aircraft.
   */
  function fetchTypePhoto(name: string) {
    // "Airbus A320-232" -> model token "a320"; "Boeing 737-8AS" -> "737"
    const model = name.toLowerCase().split(/\s+/).map((w) => w.split('-')[0]).find((w) => /\d/.test(w)) ?? ''
    if (!model) return Promise.resolve(null)
    return wikiLeadImage(name.replace(/-\w+/g, ''), (t) => t.includes(model) && !/^(list|accidents|incidents)/.test(t))
  }

  function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
    res.end(JSON.stringify(body))
  }

  function sendError(res: ServerResponse, info: ErrorInfo) {
    const status = info.kind === 'rate_limited' || info.kind === 'budget' ? 429 : info.kind === 'timeout' ? 504 : 502
    json(res, status, { error: info }, info.retryAfter ? { 'retry-after': String(info.retryAfter) } : {})
  }

  const meta = (r: Result<unknown>) => ({
    fetchedAt: r.entry.at,
    ageMs: Date.now() - r.entry.at,
    cached: r.cached,
    stale: r.stale,
    ...(r.error ? { error: r.error } : {}),
  })

  return async function handler(req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) {
    if (req.method !== 'GET') return next()
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      if (url.pathname === '/status') {
        const now = Date.now()
        return json(res, 200, {
          provider: 'opensky',
          authenticated,
          pollMs: cfg.pollMs,
          creditsPerRequest: CREDITS_PER_WORLD_REQUEST,
          dailyCredits: cfg.dailyCredits,
          creditsUsedToday: creditsUsed(), // counted by this server, not an OpenSky-reported figure
          windowResetsAt: (usage.bucket + 1) * DAY_MS,
          apiRemaining: remaining ?? null, // null unless OpenSky reported it
          blockedForSeconds: sky.blockedUntil > now ? Math.ceil((sky.blockedUntil - now) / 1000) : 0,
          lastOkAt: lastOkAt || null,
          lastError,
        })
      }

      if (url.pathname === '/world') {
        // A little shorter than the browser's poll interval, so its next request is never answered from cache.
        const r = await cached('world', cfg.pollMs * 0.9, sky, fetchWorld)
        return json(res, 200, {
          ...meta(r),
          attribution: 'Flight data: The OpenSky Network, https://opensky-network.org',
          time: r.entry.value.time,
          count: r.entry.value.rows.length,
          rows: r.entry.value.rows,
        })
      }

      const track = /^\/track\/([0-9a-fA-F]{6})$/.exec(url.pathname)
      if (track) {
        const hex = track[1].toLowerCase()
        // What this server has recorded itself is free and exact; OpenSky's track is a bonus.
        const mine = recorded(hex)
        let sky_: Result<TrackInfo | null> | undefined
        try {
          sky_ = await cached(`tr:${hex}`, 90_000, sky, () => fetchTrack(hex))
        } catch (e) {
          if (!mine) throw e
        }
        const theirs = sky_?.entry.value ?? null
        if (theirs && mine) {
          // OpenSky's track up to its last point, then our own later positions
          const end = theirs.points[theirs.points.length - 1][2]
          const later = mine.points.filter((p) => p[2] > end)
          return json(res, 200, { ...(sky_ ? meta(sky_) : {}), source: 'opensky+recorded', track: { ...theirs, endTime: Math.max(theirs.endTime, mine.endTime), points: [...theirs.points, ...later] } })
        }
        if (theirs) return json(res, 200, { ...meta(sky_!), source: 'opensky', track: theirs })
        return json(res, 200, { ...(sky_ ? meta(sky_) : {}), source: mine ? 'recorded' : 'opensky', track: mine })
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

      if (url.pathname === '/type-photo') {
        const name = (url.searchParams.get('name') ?? '').trim().slice(0, 60)
        if (name.length < 3) return json(res, 400, { error: { kind: 'bad_request', message: 'name is required' } })
        const r = await cached(`ty:${name.toLowerCase()}`, 14 * 86_400_000, wiki, () => fetchTypePhoto(name))
        return json(res, 200, { photo: r.entry.value })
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
