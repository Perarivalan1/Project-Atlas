import { Home, Orbit } from 'lucide-react'
import type { ReactNode } from 'react'

interface Props {
  rotating: boolean
  onHome: () => void
  onToggleRotate: () => void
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
      className={`grid h-8 w-8 place-items-center transition-colors ${
        active ? 'text-accent' : 'text-ink-dim hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

export function GlobeControls(p: Props) {
  return (
    <div className="absolute right-6 top-1/2 -translate-y-1/2 flex flex-col divide-y divide-line rounded border border-line bg-navy-950/70 backdrop-blur">
      <Btn label="Reset view" onClick={p.onHome}>
        <Home size={15} strokeWidth={1.5} />
      </Btn>
      <Btn
        label={p.rotating ? 'Stop auto-rotate' : 'Start auto-rotate'}
        onClick={p.onToggleRotate}
        active={p.rotating}
      >
        <Orbit size={15} strokeWidth={1.5} />
      </Btn>
    </div>
  )
}
