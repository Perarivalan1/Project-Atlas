// The night side as one soft-edged image, drawn in the map's own (Web Mercator) layout.
import { subsolarPoint, sunAltitude } from './sun'

const SIZE = 256
const MAX_LAT = 85.051129
const NIGHT_ALPHA = 0.68

export const NIGHT_CORNERS: [[number, number], [number, number], [number, number], [number, number]] = [
  [-180, MAX_LAT],
  [180, MAX_LAT],
  [180, -MAX_LAT],
  [-180, -MAX_LAT],
]

const smooth = (from: number, to: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

/** A data URL: clear by day, a warm rim at sunset, deep blue after astronomical dusk. */
export function nightImage(ms: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(SIZE, SIZE)
  const sun = subsolarPoint(ms)
  for (let y = 0; y < SIZE; y++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / SIZE))) * 180) / Math.PI
    for (let x = 0; x < SIZE; x++) {
      const altitude = sunAltitude(lat, ((x + 0.5) / SIZE) * 360 - 180, sun)
      const dark = smooth(3, -14, altitude)
      const dusk = Math.max(0, 1 - Math.abs(altitude) / 7) // strongest with the sun on the horizon
      const i = (y * SIZE + x) * 4
      image.data[i] = 2 + 150 * dusk
      image.data[i + 1] = 6 + 62 * dusk
      image.data[i + 2] = 20 + 20 * dusk
      image.data[i + 3] = 255 * Math.min(1, dark * NIGHT_ALPHA + dusk * 0.08)
    }
  }
  ctx.putImageData(image, 0, 0)
  return canvas.toDataURL()
}
