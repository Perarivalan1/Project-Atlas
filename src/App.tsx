import { GlobeControls } from './components/GlobeControls'
import { Starfield } from './components/Starfield'
import { useGlobe } from './hooks/useGlobe'

function fmtCoord(v: number, pos: string, neg: string) {
  return `${Math.abs(v).toFixed(2)}° ${v >= 0 ? pos : neg}`
}

function wrapLng(lng: number) {
  return ((((lng + 180) % 360) + 360) % 360) - 180
}

export default function App() {
  const g = useGlobe()

  return (
    <div className="relative h-full w-full overflow-hidden bg-void">
      {/* Procedural starfield behind the transparent MapLibre globe canvas. */}
      <Starfield viewRef={g.viewRef} />

      {/* Inline style on purpose: maplibre-gl.css sets position:relative on this node and would beat a utility class. */}
      <div ref={g.containerRef} style={{ position: 'absolute', inset: 0 }} />

      <header className="pointer-events-none absolute left-6 top-5 select-none">
        <div className="text-[15px] font-medium tracking-[0.35em] text-ink">ATLAS</div>
        <div className="mt-1 text-[10px] tracking-[0.2em] text-ink-dim">GLOBAL VIEW</div>
      </header>

      <div className="pointer-events-none absolute bottom-6 left-6 select-none font-mono text-[11px] text-ink-dim">
        <div>
          {fmtCoord(g.view.lat, 'N', 'S')} · {fmtCoord(wrapLng(g.view.lng), 'E', 'W')} · z
          {g.view.zoom.toFixed(1)}
        </div>
      </div>

      <GlobeControls
        rotating={g.rotating}
        onHome={g.home}
        onToggleRotate={() => g.setRotating(!g.rotating)}
      />

      {g.status !== 'ready' && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="text-center font-mono text-[11px] tracking-widest text-ink-dim">
            {g.status === 'loading' ? 'LOADING GLOBE…' : 'GLOBE FAILED TO LOAD'}
            {g.error && (
              <div className="mx-auto mt-2 max-w-md break-words normal-case tracking-normal text-red-400">
                {g.error}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
