// Where the sun is overhead, and how high it stands anywhere else. Accurate to a fraction of a degree.

const RAD = Math.PI / 180
const J2000 = Date.UTC(2000, 0, 1, 12)

/** The point on Earth with the sun straight overhead at time `ms`. */
export function subsolarPoint(ms: number): { lat: number; lon: number } {
  const d = (ms - J2000) / 86_400_000
  const anomaly = (357.529 + 0.98560028 * d) * RAD
  const ecliptic = (280.459 + 0.98564736 * d + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD
  const tilt = (23.439 - 0.00000036 * d) * RAD
  const rightAscension = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic)) / RAD
  const siderealTime = 280.46061837 + 360.98564736629 * d
  return {
    lat: Math.asin(Math.sin(tilt) * Math.sin(ecliptic)) / RAD,
    lon: ((((rightAscension - siderealTime + 180) % 360) + 360) % 360) - 180,
  }
}

/** Height of the sun above the horizon, in degrees. */
export function sunAltitude(lat: number, lon: number, sun: { lat: number; lon: number }): number {
  const s =
    Math.sin(lat * RAD) * Math.sin(sun.lat * RAD) +
    Math.cos(lat * RAD) * Math.cos(sun.lat * RAD) * Math.cos((lon - sun.lon) * RAD)
  return Math.asin(Math.max(-1, Math.min(1, s))) / RAD
}
