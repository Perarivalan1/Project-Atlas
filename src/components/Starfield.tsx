import { useEffect, useRef, type RefObject } from 'react'

export interface StarfieldViewRef {
  lng: number
  lat: number
  zoom: number
}

interface Props {
  /** Mutated directly on map move so parallax runs without React re-renders. */
  viewRef: RefObject<StarfieldViewRef>
}

// Slight colour temperature variation (mostly white, subtle blue/warm tints).
const STAR_COLORS = [
  '242,246,255', // crisp white
  '230,238,255', // cool white
  '204,224,255', // faint blue-white
  '180,208,255', // subtle blue
  '255,244,228', // warm white
  '255,226,194', // faint warm amber
] as const

const STAR_COUNT = 520
const PARALLAX_PX_PER_DEG = 0.65

/** Deterministic Mulberry32 PRNG. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface StarData {
  count: number
  // Normalized [0, 1] base positions.
  nx: Float32Array
  ny: Float32Array
  size: Float32Array
  baseAlpha: Float32Array
  colorIdx: Uint8Array
  depth: Float32Array
  // Non-zero twinkleAmp only on a small subset (~14%) of stars.
  twinkleAmp: Float32Array
  twinkleSpeed: Float32Array
  twinklePhase: Float32Array
}

function generateStars(count: number, seed: number): StarData {
  const rand = mulberry32(seed)
  const nx = new Float32Array(count)
  const ny = new Float32Array(count)
  const size = new Float32Array(count)
  const baseAlpha = new Float32Array(count)
  const colorIdx = new Uint8Array(count)
  const depth = new Float32Array(count)
  const twinkleAmp = new Float32Array(count)
  const twinkleSpeed = new Float32Array(count)
  const twinklePhase = new Float32Array(count)

  // Band center angle for a subtle concentration of dust stars along the Milky Way.
  const tilt = -0.48
  const cosT = Math.cos(tilt)
  const sinT = Math.sin(tilt)

  for (let i = 0; i < count; i++) {
    let x = rand()
    let y = rand()

    // Pull ~28% of faint stars gently toward the diagonal Milky Way plane.
    if (rand() < 0.28) {
      const along = (rand() - 0.5) * 1.4
      const across = (rand() + rand() + rand() - 1.5) * 0.16
      const rx = along * cosT - across * sinT + 0.5
      const ry = along * sinT + across * cosT + 0.52
      if (rx >= 0 && rx <= 1 && ry >= 0 && ry <= 1) {
        x = rx
        y = ry
      }
    }

    nx[i] = x
    ny[i] = y

    // Power-law-like size distribution: lots of pinpoints, very few larger stars.
    const u = rand()
    if (u > 0.985) {
      size[i] = 1.6 + rand() * 0.65
      baseAlpha[i] = 0.62 + rand() * 0.28
      depth[i] = 0.45 + rand() * 0.4
    } else if (u > 0.88) {
      size[i] = 1.0 + rand() * 0.55
      baseAlpha[i] = 0.36 + rand() * 0.32
      depth[i] = 0.28 + rand() * 0.42
    } else {
      size[i] = 0.45 + rand() * 0.55
      baseAlpha[i] = 0.16 + rand() * 0.3
      depth[i] = 0.1 + rand() * 0.3
    }

    // Weight colors toward crisp white.
    const c = rand()
    if (c < 0.42) colorIdx[i] = 0
    else if (c < 0.64) colorIdx[i] = 1
    else if (c < 0.78) colorIdx[i] = 2
    else if (c < 0.86) colorIdx[i] = 3
    else if (c < 0.94) colorIdx[i] = 4
    else colorIdx[i] = 5

    // Subtle, slow twinkle on ~14% of stars.
    if (rand() < 0.14) {
      twinkleAmp[i] = 0.18 + rand() * 0.22
      twinkleSpeed[i] = 0.35 + rand() * 0.65
      twinklePhase[i] = rand() * Math.PI * 2
    }
  }

  return { count, nx, ny, size, baseAlpha, colorIdx, depth, twinkleAmp, twinkleSpeed, twinklePhase }
}

function paintBackdrop(canvas: HTMLCanvasElement, w: number, h: number) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  // Deep low-contrast space base gradient.
  const bg = ctx.createRadialGradient(
    w * 0.5,
    h * 0.5,
    Math.min(w, h) * 0.08,
    w * 0.5,
    h * 0.5,
    Math.hypot(w, h) * 0.62,
  )
  bg.addColorStop(0, '#091120')
  bg.addColorStop(0.5, '#050912')
  bg.addColorStop(1, '#020408')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)

  // Very subtle diagonal Milky Way glow band.
  ctx.save()
  ctx.translate(w * 0.5, h * 0.52)
  ctx.rotate(-0.48)
  const mw = ctx.createLinearGradient(0, -h * 0.26, 0, h * 0.26)
  mw.addColorStop(0, 'rgba(65, 92, 140, 0)')
  mw.addColorStop(0.32, 'rgba(58, 86, 136, 0.032)')
  mw.addColorStop(0.5, 'rgba(110, 142, 196, 0.055)')
  mw.addColorStop(0.68, 'rgba(62, 84, 128, 0.03)')
  mw.addColorStop(1, 'rgba(65, 92, 140, 0)')
  ctx.fillStyle = mw
  ctx.fillRect(-w * 0.9, -h * 0.26, w * 1.8, h * 0.52)

  // Faint galactic core haze offset slightly to keep it organic.
  const core = ctx.createRadialGradient(-w * 0.14, 0, 0, -w * 0.14, 0, Math.min(w, h) * 0.36)
  core.addColorStop(0, 'rgba(165, 185, 224, 0.055)')
  core.addColorStop(0.5, 'rgba(92, 118, 168, 0.025)')
  core.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = core
  ctx.fillRect(-w * 0.6, -h * 0.38, w * 1.0, h * 0.76)
  ctx.restore()
}

function wrap(value: number, span: number): number {
  const m = value % span
  return m < 0 ? m + span : m
}

/**
 * Low-contrast, DPR-aware procedural starfield rendered behind the transparent
 * MapLibre globe canvas. Uses typed arrays generated once and respects
 * `prefers-reduced-motion`.
 */
export function Starfield({ viewRef }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const stars = generateStars(STAR_COUNT, 0x41a75c21)
    const backdrop = document.createElement('canvas')
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    let reducedMotion = motionQuery.matches

    let width = 1
    let height = 1
    let dpr = 1
    let raf = 0

    // Smoothed parallax offset in degrees (relative to initial view).
    let smoothLng = viewRef.current.lng
    let smoothLat = viewRef.current.lat

    const drawFrame = (timeSec: number, useMotion: boolean) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.drawImage(backdrop, 0, 0, width, height)

      // Smoothly unwrap longitude delta across the ±180° seam.
      const targetLng = viewRef.current.lng
      const targetLat = viewRef.current.lat
      if (useMotion) {
        // smoothLng is unbounded, so take the difference modulo a full turn
        const dLng = (((((targetLng - smoothLng) % 360) + 540) % 360) + 360) % 360 - 180
        smoothLng += dLng * 0.26
        smoothLat += (targetLat - smoothLat) * 0.26
      }

      const ox = useMotion ? -smoothLng * PARALLAX_PX_PER_DEG : 0
      const oy = useMotion ? smoothLat * PARALLAX_PX_PER_DEG * 0.55 : 0

      for (let i = 0; i < stars.count; i++) {
        const d = stars.depth[i]
        const sx = wrap(stars.nx[i] * width + ox * d, width)
        const sy = wrap(stars.ny[i] * height + oy * d, height)

        let alpha = stars.baseAlpha[i]
        const amp = stars.twinkleAmp[i]
        if (useMotion && amp > 0) {
          alpha *= 1 + Math.sin(timeSec * stars.twinkleSpeed[i] + stars.twinklePhase[i]) * amp
          if (alpha > 1) alpha = 1
          if (alpha < 0.05) alpha = 0.05
        }

        const r = stars.size[i]
        const rgb = STAR_COLORS[stars.colorIdx[i]]

        // Soft radial glow only on the brightest ~1.5% of stars.
        if (r > 1.55) {
          const haloR = r * 3.8
          const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, haloR)
          g.addColorStop(0, `rgba(${rgb},${(alpha * 0.36).toFixed(3)})`)
          g.addColorStop(0.35, `rgba(${rgb},${(alpha * 0.1).toFixed(3)})`)
          g.addColorStop(1, `rgba(${rgb},0)`)
          ctx.fillStyle = g
          ctx.beginPath()
          ctx.arc(sx, sy, haloR, 0, Math.PI * 2)
          ctx.fill()
        }

        ctx.fillStyle = `rgba(${rgb},${alpha.toFixed(3)})`
        if (r <= 0.95) {
          ctx.fillRect(sx - r * 0.5, sy - r * 0.5, r, r)
        } else {
          ctx.beginPath()
          ctx.arc(sx, sy, r * 0.65, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5) // soft dots: more pixels only cost more
      width = Math.max(1, window.innerWidth)
      height = Math.max(1, window.innerHeight)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      backdrop.width = Math.round(width * dpr)
      backdrop.height = Math.round(height * dpr)
      const bCtx = backdrop.getContext('2d')
      if (bCtx) {
        bCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
        paintBackdrop(backdrop, width, height)
      }
      if (reducedMotion) {
        drawFrame(0, false)
      }
    }

    let drawn = 0
    // Zoomed in, the map covers every pixel of this canvas, so there is nothing to redraw.
    const covered = () => {
      const { zoom, lat } = viewRef.current
      const globeRadius = (512 * 2 ** zoom) / (2 * Math.PI) / Math.cos((Math.min(80, Math.abs(lat)) * Math.PI) / 180)
      return globeRadius > 0.75 * Math.hypot(width, height) // 1.5 × half the diagonal
    }
    const loop = (now: number) => {
      if (now - drawn >= 32 && !covered()) {
        drawn = now // about 30 fps is enough for twinkling
        drawFrame(now * 0.001, true)
      }
      raf = requestAnimationFrame(loop)
    }

    const startOrStop = () => {
      cancelAnimationFrame(raf)
      if (reducedMotion) {
        drawFrame(0, false)
      } else {
        raf = requestAnimationFrame(loop)
      }
    }

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches
      startOrStop()
    }

    resize()
    startOrStop()
    window.addEventListener('resize', resize)
    motionQuery.addEventListener('change', onMotionChange)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      motionQuery.removeEventListener('change', onMotionChange)
    }
  }, [viewRef])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 block"
    />
  )
}
