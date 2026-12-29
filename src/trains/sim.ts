// Timetable simulation. Pure functions: no DOM, no map.

export type LngLat = [number, number]

export interface TrainData {
  snapshot: string
  types: string[]
  stations: Array<[code: string, name: string, lon: number, lat: number]>
  segments: number[][] // station indices from one halt to the next
  approx: number[]
  /** real track between two neighbouring stations, keyed "low-high": deltas in 1e-5 degrees */
  tracks?: Record<string, number[]>
  /** days: bit 0 = Sunday. times: [arr0, dep0, arr1, dep1, ...] minutes after 00:00 of the origin day */
  trains: Array<[no: string, name: string, type: number, days: number, segs: number[], times: number[]]>
}

/** A polyline with the distance in km to each vertex. */
export interface Line {
  pts: LngLat[]
  km: number[]
}

export interface Run {
  train: number
  /** IST calendar day (days since 1970) on which this run left its origin. Stays valid across midnight. */
  day: number
}

export interface State {
  /** leg being run, or just finished */
  leg: number
  /** 0..1 along that leg */
  f: number
  halted: boolean
  speedKmh: number
  prevStop: number
  nextStop: number
  phase: 'waiting' | 'running' | 'halted' | 'arrived'
}

const RAD = Math.PI / 180
const IST_MS = 5.5 * 3600_000

export function distKm(a: LngLat, b: LngLat): number {
  const x = (b[0] - a[0]) * RAD * Math.cos(((a[1] + b[1]) / 2) * RAD)
  const y = (b[1] - a[1]) * RAD
  return 6371 * Math.hypot(x, y)
}

export function bearing(a: LngLat, b: LngLat): number {
  const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD)
  return (Math.atan2(x, b[1] - a[1]) / RAD + 360) % 360
}

export function makeLine(pts: LngLat[]): Line {
  const km = [0]
  for (let i = 1; i < pts.length; i++) km.push(km[i - 1] + distKm(pts[i - 1], pts[i]))
  return { pts, km }
}

export const lengthKm = (l: Line) => l.km[l.km.length - 1]

/** Point and direction `d` km along the line. Beyond either end it carries straight on. */
export function pointAt(l: Line, d: number): { p: LngLat; heading: number } {
  const n = l.pts.length
  if (n < 2) return { p: l.pts[0], heading: 0 }
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (l.km[mid] <= d) lo = mid
    else hi = mid
  }
  const a = l.pts[lo]
  const b = l.pts[lo + 1]
  const span = l.km[lo + 1] - l.km[lo]
  const k = span > 0 ? (d - l.km[lo]) / span : 0
  return { p: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], heading: bearing(a, b) }
}

/** The part of the line between two distances. */
export function slice(l: Line, from: number, to: number): LngLat[] {
  const out: LngLat[] = [pointAt(l, from).p]
  for (let i = 0; i < l.pts.length; i++) if (l.km[i] > from && l.km[i] < to) out.push(l.pts[i])
  out.push(pointAt(l, to).p)
  return out
}

/** Days since 1970-01-01 in IST, whatever the viewer's time zone is. */
export const istDay = (ms: number) => Math.floor((ms + IST_MS) / 86_400_000)
/** Minutes after 00:00 IST of `day`; more than 1440 on later days. */
export const minuteOfRun = (ms: number, day: number) => (ms + IST_MS) / 60_000 - day * 1440
/** 0 = Sunday. 1970-01-01 was a Thursday. */
const weekdayOf = (day: number) => (((day + 4) % 7) + 7) % 7
export const runsOn = (days: number, day: number) => (days & (1 << weekdayOf(day))) !== 0
export const dayText = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10)

const firstDep = (times: number[]) => times[1]
const lastArr = (times: number[]) => times[times.length - 2]

/** Every run that is between its first departure and final arrival at `ms`. */
export function activeRuns(data: TrainData, ms: number): Run[] {
  const today = istDay(ms)
  const out: Run[] = []
  data.trains.forEach((t, i) => {
    const [, , , days, , times] = t
    for (let day = today; (today - day) * 1440 <= lastArr(times); day--) {
      if (!runsOn(days, day)) continue
      const m = minuteOfRun(ms, day)
      if (m >= firstDep(times) && m <= lastArr(times)) out.push({ train: i, day })
    }
  })
  return out
}

/** The run of one train to show: the one under way (latest started), otherwise the next to leave. */
export function runFor(data: TrainData, train: number, ms: number): Run | undefined {
  const today = istDay(ms)
  const [, , , days, , times] = data.trains[train]
  for (let day = today; (today - day) * 1440 <= lastArr(times); day--) {
    const m = minuteOfRun(ms, day)
    if (runsOn(days, day) && m >= firstDep(times) && m <= lastArr(times)) return { train, day }
  }
  for (let day = today; day <= today + 7; day++) if (runsOn(days, day) && minuteOfRun(ms, day) < firstDep(times)) return { train, day }
  return undefined
}

/** Accelerate, cruise, brake: distance fraction and speed (fraction per minute) after `t` of `T` minutes. */
export function profile(t: number, T: number): { f: number; v: number } {
  if (T <= 0 || t >= T) return { f: 1, v: 0 }
  if (t <= 0) return { f: 0, v: 0 }
  const r = Math.min(1.5, T / 4)
  const top = 1 / (T - r)
  if (t < r) return { f: (top * t * t) / (2 * r), v: (top * t) / r }
  if (t <= T - r) return { f: top * (t - r / 2), v: top }
  const left = T - t
  return { f: 1 - (top * left * left) / (2 * r), v: (top * left) / r }
}

export function stateAt(times: number[], minute: number, legKm: (leg: number) => number): State {
  const legs = times.length / 2 - 1
  if (minute < firstDep(times)) return { leg: 0, f: 0, halted: true, speedKmh: 0, prevStop: 0, nextStop: 1, phase: 'waiting' }
  if (minute >= lastArr(times)) return { leg: legs - 1, f: 1, halted: true, speedKmh: 0, prevStop: legs, nextStop: legs, phase: 'arrived' }
  // last leg whose departure is not after `minute`
  let lo = 0
  let hi = legs
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[2 * mid + 1] <= minute) lo = mid
    else hi = mid
  }
  const dep = times[2 * lo + 1]
  const arr = times[2 * lo + 2]
  if (minute >= arr) return { leg: lo, f: 1, halted: true, speedKmh: 0, prevStop: lo + 1, nextStop: lo + 2, phase: 'halted' }
  const { f, v } = profile(minute - dep, arr - dep)
  return { leg: lo, f, halted: false, speedKmh: v * legKm(lo) * 60, prevStop: lo, nextStop: lo + 1, phase: 'running' }
}

export const stationPos = (data: TrainData, i: number): LngLat => [data.stations[i][2], data.stations[i][3]]

/** The line from station `a` to station `b`: along real track when known, otherwise straight. */
export function hopPoints(data: TrainData, a: number, b: number): LngLat[] {
  const deltas = data.tracks?.[a < b ? `${a}-${b}` : `${b}-${a}`]
  if (!deltas) return [stationPos(data, a), stationPos(data, b)]
  const pts: LngLat[] = []
  for (let i = 0, x = 0, y = 0; i < deltas.length; i += 2) pts.push([(x += deltas[i]) / 1e5, (y += deltas[i + 1]) / 1e5])
  return a < b ? pts : pts.reverse()
}

/** Hops joined end to end; `ends[k]` is the vertex where station `nodes[k]` is reached. */
export function joinHops(data: TrainData, nodes: number[]): { pts: LngLat[]; ends: number[] } {
  const pts: LngLat[] = []
  const ends = [0]
  for (let i = 0; i + 1 < nodes.length; i++) {
    for (const p of hopPoints(data, nodes[i], nodes[i + 1])) {
      const last = pts[pts.length - 1]
      if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p)
    }
    ends.push(pts.length - 1)
  }
  return { pts, ends }
}

/** A position reported by RailRadar: a station, and how far the train is past it. */
export interface Report {
  code: string
  km: number
  atStation: boolean
  speedKmh?: number
}

/**
 * Where a report falls on a route, in km. `nodes` are the route's stations with their km.
 * `expected` picks the right one when a route passes a station twice. Undefined if the station is not on the route.
 */
export function reportedKm(nodes: Array<[code: string, km: number]>, r: Report, expected: number): number | undefined {
  const end = nodes[nodes.length - 1]?.[1]
  const found = nodes.filter(([code]) => code === r.code).map(([, km]) => Math.min(end, km + r.km))
  return found.sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected))[0]
}

/** The state of a train that was reported `km` along its route. */
export function stateFromKm(stopKm: number[], km: number, atStation: boolean, speedKmh: number): State {
  const stops = stopKm.length
  const halt = atStation ? stopKm.findIndex((s) => Math.abs(s - km) < 0.3) : -1
  let prev = 0
  while (prev < stops - 1 && stopKm[prev + 1] <= km) prev++
  if (halt >= 0) prev = halt
  const leg = Math.min(prev, stops - 2)
  const span = stopKm[leg + 1] - stopKm[leg]
  const f = halt >= 0 ? (halt === stops - 1 ? 1 : 0) : Math.max(0, Math.min(1, span > 0 ? (km - stopKm[leg]) / span : 0))
  const phase = prev === stops - 1 ? 'arrived' : halt >= 0 ? 'halted' : 'running'
  return { leg, f, halted: phase !== 'running', speedKmh: atStation ? 0 : speedKmh, prevStop: prev, nextStop: Math.min(prev + 1, stops - 1), phase }
}

/** The timetable minute at which a run reaches `km`: the inverse of stateAt. */
export function minuteAtKm(times: number[], stopKm: number[], km: number): number {
  let leg = 0
  while (leg < stopKm.length - 2 && stopKm[leg + 1] <= km) leg++
  const dep = times[2 * leg + 1]
  const arr = times[2 * leg + 2]
  const span = stopKm[leg + 1] - stopKm[leg]
  const target = span > 0 ? Math.max(0, Math.min(1, (km - stopKm[leg]) / span)) : 1
  let lo = 0
  let hi = arr - dep
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2
    if (profile(mid, arr - dep).f < target) lo = mid
    else hi = mid
  }
  return dep + hi
}

export function makeGeometry(data: TrainData) {
  const cache = new Map<number, Line>()
  const segment = (id: number): Line => {
    let line = cache.get(id)
    if (!line) cache.set(id, (line = makeLine(joinHops(data, data.segments[id]).pts)))
    return line
  }
  /** Station index of halt `k` of a train. */
  const stopStation = (train: number, k: number) => {
    const segs = data.trains[train][4]
    return k < segs.length ? data.segments[segs[k]][0] : data.segments[segs[k - 1]].at(-1)!
  }
  /** Where a run is, `delayMin` behind its timetable. */
  const locate = (run: Run, ms: number, delayMin = 0) => {
    const t = data.trains[run.train]
    const minute = minuteOfRun(ms, run.day) - delayMin
    const s = stateAt(t[5], minute, (leg) => lengthKm(segment(t[4][leg])))
    const line = segment(t[4][s.leg])
    return { state: s, ...pointAt(line, s.f * lengthKm(line)) }
  }
  return { segment, stopStation, locate }
}

/** "HH:MM" for minutes after the origin day's midnight, with "+n" for later days. */
export function clockText(min: number): string {
  const day = Math.floor(min / 1440)
  const m = ((Math.round(min) % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}${day > 0 ? ` +${day}` : ''}`
}
