import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFlightsHandler, readConfig } from '../server/flightsApi.ts'

async function world(env: Record<string, string>, wide: boolean, openSkyLagS = 0, lolDown = false) {
  const calls: Array<{ url: string; auth?: string }> = []
  const now = Math.floor(Date.now() / 1000)
  const real = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
    const url = String(input)
    calls.push({ url, auth: init?.headers?.authorization })
    if (url.includes('openid-connect')) return Response.json({ access_token: 'T', expires_in: 1800 })
    if (url.includes('states/all')) {
      const t = now - openSkyLagS
      return Response.json({ time: t, states: [['abc123', 'X', 'IN', t - 5, t, 80, 13, 1000, false, 200, 90, 0, null, 1000, null]] })
    }
    if (lolDown && url.includes('adsb.lol')) return new Response('', { status: 429 })
    return Response.json({ now: now * 1000, ac: [{ hex: 'def456', lat: 13, lon: 80, seen_pos: 1 }] })
  }) as typeof fetch
  let body = ''
  const res = { statusCode: 200, setHeader() {}, end: (s: string) => (body = s) }
  try {
    await createFlightsHandler(readConfig(env, '.'))({ method: 'GET', url: `/world?lat=13&lon=80${wide ? '&wide=1' : ''}` } as never, res as never, () => {})
  } finally {
    globalThis.fetch = real
  }
  return { calls, rows: (JSON.parse(body) as { rows: unknown[][] }).rows }
}

test('OpenSky uses an OAuth2 bearer token', async () => {
  const { calls } = await world({ OPENSKY_CLIENT_ID: 'a', OPENSKY_CLIENT_SECRET: 'b' }, true)
  assert.equal(calls.find((c) => c.url.includes('states/all'))?.auth, 'Bearer T')
})

test('older snapshots have their ages restated', async () => {
  const { rows } = await world({}, true, 60)
  const age = rows.find((r) => r[0] === 'abc123')![11] as number
  assert.ok(age >= 65 && age <= 68, String(age))
})

test('positions that are too old are dropped', async () => {
  const { rows } = await world({}, true, 600)
  assert.equal(rows.some((r) => r[0] === 'abc123'), false)
})

test('airplanes.live is called once when adsb.lol is blocked', async () => {
  const { calls } = await world({}, false, 0, true)
  assert.equal(calls.filter((c) => c.url.includes('airplanes.live')).length, 1)
})
