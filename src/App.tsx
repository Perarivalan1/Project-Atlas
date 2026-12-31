import { useEffect, useState } from 'react'
import { GlobeControls } from './components/GlobeControls'
import { Starfield } from './components/Starfield'
import { useGlobe } from './globe/useGlobe'

function fmtCoord(v: number, pos: string, neg: string) {
  return `${Math.abs(v).toFixed(2)}° ${v >= 0 ? pos : neg}`
}

function wrapLng(lng: number) {
  return ((((lng + 180) % 360) + 360) % 360) - 180
}

export default function App() {
  const g = useGlobe()
  const [progress, setProgress] = useState(0)
  const [loaderGone, setLoaderGone] = useState(false)
  const [loaderFading, setLoaderFading] = useState(false)
  const [minWaitDone, setMinWaitDone] = useState(false)

  // Hold the launch screen briefly so it does not just flash
  useEffect(() => {
    const start = Date.now()
    const MIN_MS = 250
    const tick = window.setInterval(() => {
      const elapsed = Date.now() - start
      const pct = Math.min(100, (elapsed / MIN_MS) * 100)
      setProgress(pct)
      if (elapsed >= MIN_MS) {
        setMinWaitDone(true)
        window.clearInterval(tick)
      }
    }, 60)
    return () => window.clearInterval(tick)
  }, [])

  useEffect(() => {
    if (g.status === 'ready' && minWaitDone) {
      const fade = window.setTimeout(() => setLoaderFading(true), 40)
      const done = window.setTimeout(() => setLoaderGone(true), 440)
      return () => {
        window.clearTimeout(fade)
        window.clearTimeout(done)
      }
    }
  }, [g.status, minWaitDone])

  const displayProgress = g.status === 'ready' && minWaitDone ? 100 : Math.min(99, progress)

  const stageLabel =
    g.status === 'error'
      ? 'UNABLE TO INITIALIZE GLOBE'
      : g.status === 'ready' && minWaitDone
        ? 'READY'
        : displayProgress < 35
          ? 'GLOBE & IMAGERY'
          : displayProgress < 70
            ? 'TERRAIN & AIRSPACE'
            : 'LIVE TELEMETRY'

  return (
    <div className="relative h-full w-full overflow-hidden bg-void">
      {/* Procedural starfield behind the transparent MapLibre globe canvas. */}
      <Starfield viewRef={g.viewRef} />

      {/* Inline style on purpose: maplibre-gl.css sets position:relative on this node and would beat a utility class. */}
      <div ref={g.containerRef} style={{ position: 'absolute', inset: 0 }} />

      <header className="pointer-events-none absolute left-4 top-[max(16px,env(safe-area-inset-top))] select-none sm:left-[22px] sm:top-5">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_8px_rgba(56,189,248,0.85)]" />
          <div className="text-[13px] font-semibold tracking-[0.36em] text-ink sm:text-[14px]">ATLAS</div>
        </div>
        <div className="mt-0.5 pl-3.5 text-[9px] font-medium tracking-[0.22em] text-ink-dim max-sm:hidden">{g.traffic === 'flights' ? 'LIVE AIRSPACE' : 'INDIAN RAILWAYS'}</div>
      </header>

      <div className="pointer-events-none absolute bottom-5 right-6 hidden select-none rounded-full border border-line bg-navy-950/60 px-3 py-1 font-mono text-[10px] tracking-wider text-ink-dim backdrop-blur-md sm:block">
        {fmtCoord(g.view.lat, 'N', 'S')} · {fmtCoord(wrapLng(g.view.lng), 'E', 'W')} · Z{g.view.zoom.toFixed(1)}
      </div>

      <div className="pointer-events-auto absolute right-4 top-[max(16px,env(safe-area-inset-top))] z-[7] flex items-center gap-0.5 rounded-full border border-line bg-navy-950/70 p-0.5 shadow-[0_8px_28px_rgba(0,0,0,0.38)] backdrop-blur-xl sm:right-6 sm:top-5">
        {(['map', 'globe'] as const).map((m) => {
          const on = g.worldMode === m
          return (
            <button
              key={m}
              type="button"
              onClick={() => g.setWorldMode(m)}
              aria-pressed={on}
              className={`rounded-full px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] transition-colors ${
                on ? 'bg-accent/20 text-sky-100' : 'text-ink-dim hover:text-ink'
              }`}
            >
              {m === 'map' ? '2D Map' : '3D Globe'}
            </button>
          )
        })}
      </div>

      <GlobeControls
        rotating={g.rotating}
        onHome={g.home}
        dayNight={g.dayNight}
        onToggleDayNight={() => g.setDayNight(!g.dayNight)}
        relief={g.relief}
        onToggleRelief={() => g.setRelief(!g.relief)}
        onToggleRotate={() => g.setRotating(!g.rotating)}
        traffic={g.traffic}
        onToggleTraffic={() => g.setTraffic(g.traffic === 'flights' ? 'trains' : 'flights')}
      />

      {!loaderGone && (
        <div
          className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#05070c] transition-opacity duration-[400ms] ease-out ${
            loaderFading ? 'pointer-events-none opacity-0' : 'opacity-100'
          }`}
        >
          {/* Minimal hairline globe meridian reticle */}
          <div className="relative grid h-28 w-28 place-items-center">
            <svg viewBox="0 0 120 120" className="h-full w-full text-slate-300/20" aria-hidden="true">
              <circle cx="60" cy="60" r="52" fill="none" stroke="currentColor" strokeWidth="0.75" />
              <ellipse cx="60" cy="60" rx="26" ry="52" fill="none" stroke="currentColor" strokeWidth="0.75" />
              <line x1="8" y1="60" x2="112" y2="60" stroke="currentColor" strokeWidth="0.75" />
              <line x1="60" y1="8" x2="60" y2="112" stroke="currentColor" strokeWidth="0.75" />
            </svg>
            <div className="absolute h-1.5 w-1.5 rounded-full bg-slate-100" />
          </div>

          <div className="mt-7 pl-[0.46em] text-[20px] font-semibold tracking-[0.46em] text-slate-100">
            ATLAS
          </div>

          {/* 1px Swiss hairline progress rail */}
          <div className="mt-7 h-px w-52 overflow-hidden bg-white/10">
            <div
              className="h-full bg-slate-100 transition-[width] duration-300 ease-out"
              style={{ width: `${Math.min(100, displayProgress)}%` }}
            />
          </div>

          <div className="mt-3.5 font-mono text-[9.5px] tracking-[0.22em] text-slate-500">
            {stageLabel}
          </div>

          {g.error && (
            <div className="mx-auto mt-3 max-w-sm px-6 text-center text-[11px] text-red-400">
              {g.error}
            </div>
          )}

          <div className="absolute bottom-[max(24px,env(safe-area-inset-bottom))] font-mono text-[9px] tracking-[0.24em] text-slate-600">
            GLOBAL AIRSPACE &amp; ORBITAL VIEW
          </div>
        </div>
      )}
    </div>
  )
}
