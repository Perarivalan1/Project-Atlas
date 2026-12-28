import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { activeRuns, istNow, makeGeometry, makeLine, pointAt, profile, runFor, stateAt, type TrainData } from '../src/trains/sim.ts'
import { routeOnRails } from '../src/trains/snap.ts'

const ist = (s: string) => Date.parse(`${s}+05:30`)
const data = JSON.parse(readFileSync(new URL('../public/trains/india.json', import.meta.url), 'utf8')) as TrainData
const find = (no: string) => data.trains.findIndex((t) => t[0] === no)

test('IST does not depend on the viewer time zone', () => {
  assert.deepEqual(istNow(ist('2026-12-28T01:30:00')), { minute: 90, weekday: 1, date: '2026-12-28' })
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
  assert.deepEqual(runFor(data, train, ist('2026-12-28T01:00:00')), { train, back: 1 })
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

test('rail snapping follows the track, not the straight line', () => {
  const g = (pts: number[][]) => pts.map(([lon, lat]) => ({ lon, lat }))
  const ways = [{ type: 'way', nodes: [1, 2, 3], geometry: g([[77, 28], [77.05, 28.02], [77.1, 28]]) }]
  assert.equal(routeOnRails(ways, [77, 28], [77.1, 28])?.length, 3)
  assert.equal(routeOnRails([], [77, 28], [77.1, 28]), null)
})
