import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { activeRuns, dayText, istDay, minuteAtKm, minuteOfRun, makeGeometry, makeLine, pointAt, profile, runFor, stateAt, hopPoints, joinHops, reportedKm, stateFromKm, type TrainData } from '../src/trains/sim.ts'

const ist = (s: string) => Date.parse(`${s}+05:30`)
const data = JSON.parse(readFileSync(new URL('../public/trains/india.json', import.meta.url), 'utf8')) as TrainData
const find = (no: string) => data.trains.findIndex((t) => t[0] === no)

test('IST does not depend on the viewer time zone', () => {
  const ms = ist('2026-12-28T01:30:00')
  assert.equal(minuteOfRun(ms, istDay(ms)), 90)
  assert.equal(dayText(istDay(ms)), '2026-12-28')
})

test('speed profile starts and ends at rest and never goes backwards', () => {
  let last = 0
  for (let t = 0; t <= 20; t += 0.1) {
    const { f } = profile(t, 20)
    assert.ok(f >= last - 1e-9 && f <= 1 + 1e-9)
    last = f
  }
  assert.equal(profile(20, 20).f, 1)
  assert.equal(profile(0, 0).f, 1)
})

test('halts, origin and destination', () => {
  const times = [0, 0, 60, 70, 130, 130]
  const km = () => 100
  assert.equal(stateAt(times, -1, km).phase, 'waiting')
  assert.equal(stateAt(times, 30, km).phase, 'running')
  assert.equal(stateAt(times, 65, km).phase, 'halted')
  assert.equal(stateAt(times, 71, km).leg, 1)
  assert.equal(stateAt(times, 130, km).phase, 'arrived')
})

test('a multi-day train is still found after midnight', () => {
  const train = find('12621') // Chennai 22:00, New Delhi two days later
  assert.deepEqual(runFor(data, train, ist('2026-12-28T01:00:00')), { train, day: istDay(ist('2026-12-27T12:00:00')) })
  assert.equal(activeRuns(data, ist('2026-12-28T01:00:00')).filter((r) => r.train === train).length, 2)
})

test('non-running days are respected', () => {
  const times = [0, 0, 60, 60]
  const small = { trains: [['1', 'x', 0, 1 << 2, [0], times]] } as unknown as TrainData // Tuesdays
  assert.equal(activeRuns(small, ist('2026-12-28T00:30:00')).length, 0)
  assert.equal(activeRuns(small, ist('2026-12-29T00:30:00')).length, 1)
})

test('every train in the data has consistent legs and increasing times', () => {
  for (const [no, , , days, segs, times] of data.trains) {
    assert.equal(times.length, (segs.length + 1) * 2, no)
    assert.ok(days > 0 && days < 128, no)
    for (let i = 1; i < times.length; i++) assert.ok(times[i] >= times[i - 1], no)
    for (let i = 1; i < segs.length; i++) assert.equal(data.segments[segs[i - 1]].at(-1), data.segments[segs[i]][0], no)
  }
})

test('every running train has a position inside India', () => {
  const geo = makeGeometry(data)
  const now = ist('2026-12-28T14:00:00')
  const runs = activeRuns(data, now)
  assert.ok(runs.length > 1000, String(runs.length))
  for (const run of runs) {
    const { p, state } = geo.locate(run, now)
    assert.ok(p[0] > 68 && p[0] < 98 && p[1] > 6 && p[1] < 38)
    assert.ok(Number.isFinite(state.speedKmh))
  }
})

test('points along a line', () => {
  const line = makeLine([[77, 28], [78, 28]])
  assert.ok(Math.abs(pointAt(line, line.km[1] / 2).p[0] - 77.5) < 1e-6)
  assert.ok(Math.abs(pointAt(line, 0).heading - 90) < 0.5)
})

test('track geometry follows the rails and reverses cleanly', () => {
  const tracked = { ...data, tracks: JSON.parse(readFileSync(new URL('../public/trains/tracks.json', import.meta.url), 'utf8')) as Record<string, number[]> }
  const [a, b] = Object.keys(tracked.tracks)[0].split('-').map(Number)
  assert.deepEqual(hopPoints(tracked, b, a), hopPoints(tracked, a, b).reverse())
  const nodes = [0, ...data.trains[find('12951')][4].flatMap((id) => data.segments[id])]
  nodes.shift()
  const { pts, ends } = joinHops(tracked, nodes)
  assert.equal(ends.length, nodes.length)
  assert.ok(pts.length > nodes.length * 3, String(pts.length))
})

test('a reported position is placed on the route', () => {
  const nodes: Array<[string, number]> = [['A', 0], ['B', 40], ['C', 100]]
  const report = { code: 'B', km: 12, atStation: false }
  assert.equal(reportedKm(nodes, report, 0), 52)
  assert.equal(reportedKm(nodes, { ...report, code: 'Z' }, 0), undefined)
  const st = stateFromKm([0, 100], 52, false, 80)
  assert.deepEqual([st.leg, st.f, st.phase, st.speedKmh], [0, 0.52, 'running', 80])
  assert.equal(stateFromKm([0, 40, 100], 40, true, 0).phase, 'halted')
  assert.equal(stateFromKm([0, 40, 100], 100, true, 0).phase, 'arrived')
})

test('a run keeps its position across midnight', () => {
  const before = ist('2026-12-29T23:59:50')
  const geo = makeGeometry(data)
  for (const run of activeRuns(data, before).slice(0, 300)) {
    const a = geo.locate(run, before).p
    const b = geo.locate(run, before + 20_000).p
    assert.ok(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 0.2)
  }
})

test('minuteAtKm is the inverse of the timetable position', () => {
  const times = [0, 0, 60, 65, 130, 130]
  const stopKm = [0, 80, 170]
  for (const minute of [10, 30, 59, 70, 100]) {
    const s = stateAt(times, minute, (leg) => stopKm[leg + 1] - stopKm[leg])
    const km = stopKm[s.leg] + s.f * (stopKm[s.leg + 1] - stopKm[s.leg])
    assert.ok(Math.abs(minuteAtKm(times, stopKm, km) - minute) < 0.01)
  }
})
