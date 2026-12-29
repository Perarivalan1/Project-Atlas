import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toCams } from '../server/camsApi.ts'

test('keeps only usable https cameras, nearest first', () => {
  const cam = (lat: number, extra = {}) => ({
    title: `c${lat}`, status: 'active', location: { latitude: lat, longitude: 80 },
    images: { current: { preview: 'https://x/i.jpg' } }, urls: { detail: 'https://x/p' }, ...extra,
  })
  const out = toCams([cam(13.05), cam(13.01), cam(13, { status: 'inactive' }), cam(13, { urls: { detail: 'javascript:alert(1)' } })], 13, 80)
  assert.deepEqual(out.map((c) => c.title), ['c13.01', 'c13.05'])
  assert.equal(out[0].km, 1.1)
})
