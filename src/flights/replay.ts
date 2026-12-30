// Replay: records what the live feed showed (up to 2 h, since the app opened) and plays it back.
import type { FleetPlane } from './flightFleet'
import type { SkyFrame } from './flightSky'

/** Shared clock: the replay time when replaying, otherwise now. */
export const clock = { at: null as number | null, now: () => clock.at ?? Date.now() }

export function createReplay(container: HTMLElement, onTick: (t: number | null) => void) {
  const log: Array<{ t: number; planes: Map<string, FleetPlane> }> = []
  let speed = 10
  let playing = false
  let cache: FleetPlane[] = []
  let cacheAt = -1

  const bar = document.createElement('div')
  bar.style.cssText =
    'position:absolute;top:60px;left:50%;transform:translateX(-50%);z-index:7;display:flex;align-items:center;gap:8px;padding:5px 10px;border-radius:99px;background:rgba(8,12,20,.8);border:1px solid rgba(255,255,255,.1);color:#e2e8f0;font:600 11px "Inter",system-ui,sans-serif;white-space:nowrap'
  if (window.matchMedia('(max-width: 600px)').matches) bar.style.top = 'max(160px, calc(env(safe-area-inset-top) + 152px))'
  const button = (text: string, fn: () => void) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = text
    b.style.cssText = 'border:0;border-radius:99px;padding:5px 9px;background:rgba(255,255,255,.07);color:inherit;font:inherit;cursor:pointer'
    b.onclick = fn
    return b
  }
  const play = button('⟲ Replay', () => {
    if (log.length < 2) return void (label.textContent = 'Recording… try in a moment')
    if (clock.at === null) clock.at = log[0].t
    playing = !playing
    paint()
  })
  const slider = document.createElement('input')
  slider.type = 'range'
  slider.setAttribute('aria-label', 'Replay time')
  slider.style.cssText = 'width:min(180px,28vw);accent-color:#38bdf8'
  slider.oninput = () => {
    playing = false
    seek(Number(slider.value))
  }
  const rate = button('10×', () => {
    speed = speed === 1 ? 10 : speed === 10 ? 60 : 1
    rate.textContent = `${speed}×`
  })
  const live = button('Live', () => {
    playing = false
    clock.at = null
    paint()
    onTick(null)
  })
  const label = document.createElement('span')
  bar.append(play, slider, rate, live, label)
  container.append(bar)

  function paint() {
    const on = clock.at !== null
    slider.hidden = rate.hidden = live.hidden = !on
    play.textContent = !on ? '⟲ Replay' : playing ? '❚❚' : '▶'
    label.textContent = on ? new Date(clock.now()).toLocaleTimeString() : ''
  }
  function seek(t: number) {
    clock.at = t
    paint()
    onTick(t)
  }
  const timer = window.setInterval(() => {
    if (clock.at === null || !log.length) return
    const first = log[0].t
    const end = log[log.length - 1].t
    slider.min = String(first)
    slider.max = String(end)
    if (!playing) return
    const t = Math.min(end, Math.max(first, clock.at + 100 * speed))
    if (t >= end) playing = false
    slider.value = String(t)
    seek(t)
  }, 100)
  paint()
  // hidden until 3D: playback is drawn by the 3D models only
  bar.style.display = 'none'

  /** Position of one aircraft at the replay time, interpolated between recordings. */
  function at(hex: string, t: number): FleetPlane | undefined {
    let i = log.findIndex((s) => s.t > t)
    if (i < 0) i = log.length
    const a = log[i - 1]?.planes.get(hex)
    const b = log[i]?.planes.get(hex)
    if (!a || !b) return a
    const k = (t - log[i - 1].t) / (log[i].t - log[i - 1].t)
    const mix = (x: number, y: number) => x + (y - x) * k
    const turn = (x: number, y: number) => x + ((((y - x) % 360) + 540) % 360 - 180) * k
    return { hex, lat: mix(a.lat, b.lat), lon: turn(a.lon, b.lon), altFt: mix(a.altFt, b.altFt), headingDeg: turn(a.headingDeg, b.headingDeg), speedKt: mix(a.speedKt, b.speedKt) }
  }

  return {
    setVisible(on: boolean) {
      bar.style.display = on ? 'flex' : 'none'
      if (on || clock.at === null) return
      playing = false
      clock.at = null
      paint()
      onTick(null)
    },
    record(planes: FleetPlane[]) {
      const t = Date.now()
      if (!planes.length || (log.length && t - log[log.length - 1].t < 5000)) return
      log.push({ t, planes: new Map(planes.map((p) => [p.hex, { ...p }])) })
      while (log.length > 1440 || t - log[0].t > 7_200_000) log.shift()
    },
    planes(live: FleetPlane[]): FleetPlane[] {
      const t = clock.at
      if (t === null) return live
      if (t !== cacheAt) {
        cacheAt = t
        const snap = [...log].reverse().find((s) => s.t <= t) ?? log[0]
        // speed 0 stops the fleet view from extrapolating past the replay time
        cache = [...(snap?.planes.keys() ?? [])].map((hex) => ({ ...at(hex, t)!, speedKt: 0 }))
      }
      return cache
    },
    frame(f: SkyFrame): SkyFrame {
      const p = clock.at === null ? undefined : at(f.hex, clock.at)
      if (!p) return f
      let end = 0
      let best = Infinity
      f.trail.forEach(([lon, lat], i) => {
        const d = Math.hypot(lon - p.lon, lat - p.lat)
        if (d < best) [best, end] = [d, i]
      })
      return { ...f, lat: p.lat, lon: p.lon, altFt: p.altFt, headingDeg: p.headingDeg, gsKt: p.speedKt, vrFpm: 0, trail: f.trail.slice(0, end), trailKey: `${f.trailKey}:r${end}` }
    },
    destroy() {
      window.clearInterval(timer)
      clock.at = null
      bar.remove()
    },
  }
}
