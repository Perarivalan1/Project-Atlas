import { Home, Moon, Mountain, Orbit, Plane, TrainFront } from 'lucide-react'
import type { ReactNode } from 'react'

interface Props {
  rotating: boolean
  onHome: () => void
  dayNight: boolean
  onToggleDayNight: () => void
  relief: boolean
  onToggleRelief: () => void
  onToggleRotate: () => void
  traffic: 'flights' | 'trains'
  onToggleTraffic: () => void
}

function Btn({
  label,
  onClick,
  active,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid h-9 w-9 place-items-center rounded-full transition-colors ${
        active
          ? 'bg-accent/15 text-accent'
          : 'text-ink-dim hover:bg-white/5 hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

export function GlobeControls(p: Props) {
  return (
    <div className="absolute bottom-[max(18px,env(safe-area-inset-bottom))] right-4 z-[6] flex flex-col gap-1 rounded-full border border-line bg-navy-950/70 p-1 shadow-[0_8px_28px_rgba(0,0,0,0.4)] backdrop-blur-xl sm:bottom-auto sm:right-5 sm:top-1/2 sm:-translate-y-1/2">
      <Btn label={p.traffic === 'flights' ? 'Show India trains' : 'Show flights'} onClick={p.onToggleTraffic} active={p.traffic === 'trains'}>
        {p.traffic === 'flights' ? <TrainFront size={14} strokeWidth={1.7} /> : <Plane size={14} strokeWidth={1.7} />}
      </Btn>
      <Btn label={p.relief ? 'Hide elevation colours' : 'Show elevation colours'} onClick={p.onToggleRelief} active={p.relief}>
        <Mountain size={14} strokeWidth={1.7} />
      </Btn>
      <Btn label={p.dayNight ? 'Hide night side' : 'Show live day and night'} onClick={p.onToggleDayNight} active={p.dayNight}>
        <Moon size={14} strokeWidth={1.7} />
      </Btn>
      <Btn label="Reset view" onClick={p.onHome}>
        <Home size={14} strokeWidth={1.7} />
      </Btn>
      <Btn
        label={p.rotating ? 'Stop auto-rotate' : 'Start auto-rotate'}
        onClick={p.onToggleRotate}
        active={p.rotating}
      >
        <Orbit size={14} strokeWidth={1.7} />
      </Btn>
    </div>
  )
}
