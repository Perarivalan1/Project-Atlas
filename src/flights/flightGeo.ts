// Small geographic helpers for the ATLAS flight layer (no map or DOM dependencies).
export const RAD = Math.PI / 180

export const wrapLon = (lon: number) => ((lon + 540) % 360) - 180
export const clampLat = (lat: number) => Math.max(-89.9, Math.min(89.9, lat))

export interface LatLon {
  lat: number
  lon: number
}

/** Great-circle distance in nautical miles. */
export function distanceNm(a: LatLon, b: LatLon): number {
  const p1 = a.lat * RAD
  const p2 = b.lat * RAD
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Splits a [lon, lat] line wherever it crosses the date line, ending each piece exactly on
 * the +-180 meridian so the drawn line has no gap.
 */
export function splitAtAntimeridian(points: Array<[number, number]>): Array<Array<[number, number]>> {
  const parts: Array<Array<[number, number]>> = [[]]
  let prev: [number, number] | undefined
  for (const p of points) {
    if (prev && Math.abs(p[0] - prev[0]) > 180) {
      const east = prev[0] > 0 // moving from the east side (+) to the west side (-)
      const lonEnd = east ? 180 : -180
      const unwrapped = east ? p[0] + 360 : p[0] - 360
      const t = (lonEnd - prev[0]) / (unwrapped - prev[0])
      const lat = prev[1] + t * (p[1] - prev[1])
      parts[parts.length - 1].push([lonEnd, lat])
      parts.push([[-lonEnd, lat]])
    }
    parts[parts.length - 1].push(p)
    prev = p
  }
  return parts.filter((part) => part.length > 1)
}

/** Great-circle path from a to b as [lon, lat] pieces (split at the date line). */
export function greatCircle(a: LatLon, b: LatLon): Array<Array<[number, number]>> {
  const vec = (p: LatLon): [number, number, number] => [
    Math.cos(p.lat * RAD) * Math.cos(p.lon * RAD),
    Math.cos(p.lat * RAD) * Math.sin(p.lon * RAD),
    Math.sin(p.lat * RAD),
  ]
  const va = vec(a)
  const vb = vec(b)
  const omega = Math.acos(Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2])))
  const steps = Math.max(2, Math.min(180, Math.ceil(omega / (Math.PI / 90))))
  const sinOmega = Math.sin(omega)
  const points: Array<[number, number]> = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const wa = sinOmega < 1e-8 ? 1 - t : Math.sin((1 - t) * omega) / sinOmega
    const wb = sinOmega < 1e-8 ? t : Math.sin(t * omega) / sinOmega
    const x = va[0] * wa + vb[0] * wb
    const y = va[1] * wa + vb[1] * wb
    const z = va[2] * wa + vb[2] * wb
    points.push([Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD])
  }
  return splitAtAntimeridian(points)
}

export function formatDuration(hours: number): string {
  const totalMinutes = Math.max(1, Math.round(hours * 60))
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`
}

/** Initial bearing from a to b, degrees clockwise from north (0-360). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const p1 = a.lat * RAD
  const p2 = b.lat * RAD
  const dl = (b.lon - a.lon) * RAD
  const y = Math.sin(dl) * Math.cos(p2)
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)
  return (Math.atan2(y, x) / RAD + 360) % 360
}

/** Distance of point p from the great circle through a and b (nautical miles, unsigned). */
export function crossTrackNm(a: LatLon, b: LatLon, p: LatLon): number {
  const d13 = distanceNm(a, p) / 3440.065
  const t13 = bearingDeg(a, p) * RAD
  const t12 = bearingDeg(a, b) * RAD
  return Math.abs(Math.asin(Math.sin(d13) * Math.sin(t13 - t12))) * 3440.065
}
