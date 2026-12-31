import { test } from 'node:test'
import assert from 'node:assert/strict'
import { subsolarPoint, sunAltitude } from '../src/globe/sun.ts'

const near = (got: number, want: number, within: number) => assert.ok(Math.abs(got - want) <= within, `${got} is not within ${within} of ${want}`)

test('the sun stands over the tropics at the solstices and the equator at the equinox', () => {
  near(subsolarPoint(Date.UTC(2026, 5, 21, 12)).lat, 23.43, 0.1)
  near(subsolarPoint(Date.UTC(2026, 11, 21, 12)).lat, -23.43, 0.1)
  near(subsolarPoint(Date.UTC(2026, 2, 20, 14, 46)).lat, 0, 0.1)
})

test('noon UTC puts the sun near Greenwich, and midnight puts it on the other side', () => {
  near(subsolarPoint(Date.UTC(2026, 3, 15, 12)).lon, 0, 1)
  near(Math.abs(subsolarPoint(Date.UTC(2026, 3, 15, 0)).lon), 180, 1)
})

test('sun height is 90 under the sun and -90 opposite it', () => {
  const sun = { lat: 10, lon: 40 }
  near(sunAltitude(10, 40, sun), 90, 0.001)
  near(sunAltitude(-10, -140, sun), -90, 0.001)
})
