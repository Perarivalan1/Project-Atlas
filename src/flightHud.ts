// Flight controls and aircraft panel for ATLAS. Plain DOM, mounted inside the map
// container, so it needs no changes to React components.
export type Dot = 'green' | 'yellow' | 'red' | 'grey'

export interface HudState {
  enabled: boolean
  dot: Dot
  text: string
  count: number
  shown: number
  updated: string | null
  note: string | null
  /** where the positions come from: 'adsb.lol' or 'adsb.fi' */
  source?: string
}

export interface PanelData {
  title: string
  rows: Array<[label: string, value: string]>
  note: string | null
}

export interface Hud {
  setState(s: HudState): void
  showPanel(p: PanelData | null): void
  setSearchMessage(m: string | null): void
  destroy(): void
}

export interface HudHandlers {
  onToggle(on: boolean): void
  onSearch(q: string): void
  onClose(): void
}

const CSS = `
.atlas-flights{position:absolute;left:16px;bottom:16px;z-index:5;width:min(288px,calc(100vw - 32px));
  display:flex;flex-direction:column;gap:8px;font:12px/1.45 system-ui,-apple-system,sans-serif;color:#aab4c0}
.atlas-flights *{box-sizing:border-box}
.atlas-flights .af-card{background:rgba(7,11,17,.86);border:1px solid rgba(255,255,255,.08);border-radius:10px;
  padding:10px 12px}
.atlas-flights .af-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.atlas-flights .af-title{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#e6edf3}
.atlas-flights .af-status{display:flex;align-items:center;gap:7px;margin-top:8px;color:#cbd5e1}
.atlas-flights .af-dot{width:8px;height:8px;border-radius:50%;flex:none;background:#64748b}
.atlas-flights .af-dot[data-dot=green]{background:#34d399;box-shadow:0 0 6px #34d39988}
.atlas-flights .af-dot[data-dot=yellow]{background:#fbbf24;box-shadow:0 0 6px #fbbf2488}
.atlas-flights .af-dot[data-dot=red]{background:#f87171;box-shadow:0 0 6px #f8717188}
.atlas-flights .af-meta{margin-top:2px;white-space:pre-line;color:#7c8794;font-variant-numeric:tabular-nums}
.atlas-flights .af-note{margin-top:6px;color:#7c8794}
.atlas-flights .af-switch{width:32px;height:18px;border-radius:9px;border:1px solid rgba(255,255,255,.14);background:#1a222c;
  position:relative;cursor:pointer;padding:0;transition:background .15s}
.atlas-flights .af-switch::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;
  background:#8b97a5;transition:transform .15s,background .15s}
.atlas-flights .af-switch[aria-checked=true]{background:#14506b}
.atlas-flights .af-switch[aria-checked=true]::after{transform:translateX(14px);background:#e6edf3}
.atlas-flights .af-switch:focus-visible,.atlas-flights input:focus-visible,.atlas-flights .af-close:focus-visible{outline:2px solid #4cc9f0;outline-offset:2px}
.atlas-flights form{margin-top:10px}
.atlas-flights input{width:100%;height:30px;border-radius:6px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);
  color:#e6edf3;padding:0 9px;font:inherit;text-transform:uppercase}
.atlas-flights input::placeholder{text-transform:none;color:#6b7683}
.atlas-flights .af-msg{margin-top:5px;color:#fbbf24;min-height:0}
.atlas-flights .af-foot{margin-top:8px;font-size:10px;color:#5d6875}
.atlas-flights .af-foot a{color:inherit}
.atlas-flights .af-close{background:none;border:0;color:#8b97a5;font-size:18px;line-height:1;cursor:pointer;padding:0 2px}
.atlas-flights .af-close:hover{color:#e6edf3}
.atlas-flights .af-h{font-size:15px;color:#e6edf3;letter-spacing:.04em;font-weight:600}
.atlas-flights dl{margin:8px 0 0;display:grid;grid-template-columns:auto 1fr;gap:3px 12px}
.atlas-flights dt{color:#7c8794}
.atlas-flights dd{margin:0;color:#dbe4ee;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.atlas-flight-tip .maplibregl-popup-content{background:rgba(7,11,17,.92);color:#dbe4ee;border:1px solid rgba(255,255,255,.1);
  border-radius:6px;padding:6px 9px;font:12px/1.4 system-ui,sans-serif;white-space:pre-line;pointer-events:none}
.atlas-flight-tip .maplibregl-popup-tip{display:none}
@media(max-width:600px){.atlas-flights{left:8px;bottom:8px;width:min(230px,calc(100vw - 16px))}
  .atlas-flights .af-card{padding:8px 10px}.atlas-flights .af-meta,.atlas-flights .af-note{display:none}
  .atlas-flights input{font-size:16px;height:36px}}
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export function createFlightHud(container: HTMLElement, h: HudHandlers): Hud {
  const style = el('style')
  style.textContent = CSS
  document.head.appendChild(style)

  const root = el('div', 'atlas-flights')

  // Aircraft panel (hidden until something is selected)
  const panel = el('div', 'af-card')
  panel.hidden = true
  const panelHead = el('div', 'af-row')
  const panelTitle = el('div', 'af-h')
  const close = el('button', 'af-close', '×')
  close.type = 'button'
  close.setAttribute('aria-label', 'Close aircraft panel')
  close.addEventListener('click', h.onClose)
  panelHead.append(panelTitle, close)
  const panelList = el('dl')
  const panelNote = el('div', 'af-note')
  panel.append(panelHead, panelList, panelNote)

  // Controls
  const card = el('div', 'af-card')
  const head = el('div', 'af-row')
  const toggle = el('button', 'af-switch')
  toggle.type = 'button'
  toggle.setAttribute('role', 'switch')
  toggle.setAttribute('aria-label', 'Show flights')
  toggle.setAttribute('aria-checked', 'true')
  toggle.addEventListener('click', () => h.onToggle(toggle.getAttribute('aria-checked') !== 'true'))
  head.append(el('div', 'af-title', 'Flights'), toggle)

  const status = el('div', 'af-status')
  const dot = el('span', 'af-dot')
  dot.dataset.dot = 'grey'
  const statusText = el('span')
  status.append(dot, statusText)
  const meta = el('div', 'af-meta')
  const note = el('div', 'af-note')

  const form = el('form')
  const input = el('input')
  input.type = 'search'
  input.placeholder = 'Flight, hex or airport'
  input.setAttribute('aria-label', 'Search aircraft')
  input.autocomplete = 'off'
  input.maxLength = 20
  form.append(input)
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    h.onSearch(input.value)
  })
  const msg = el('div', 'af-msg')
  const foot = el('div', 'af-foot')
  foot.append('Source: ')
  const link = el('a', undefined, 'adsb.lol')
  link.href = 'https://adsb.lol'
  link.target = '_blank'
  link.rel = 'noreferrer'
  foot.append(link)

  card.append(head, status, meta, note, form, msg, foot)
  root.append(panel, card)
  container.appendChild(root)

  return {
    setState(s) {
      toggle.setAttribute('aria-checked', String(s.enabled))
      dot.dataset.dot = s.dot
      statusText.textContent = s.text
      meta.textContent = !s.enabled || !s.updated ? '' : `${s.count.toLocaleString()} aircraft · ${s.shown.toLocaleString()} in view\nUpdated ${s.updated}`
      note.textContent = s.note ?? ''
      if (s.source && link.textContent !== s.source) {
        link.textContent = s.source
        link.href = s.source === 'adsb.fi' ? 'https://adsb.fi' : 'https://adsb.lol'
      }
    },
    showPanel(p) {
      panel.hidden = p === null
      if (!p) return
      panelTitle.textContent = p.title
      panelList.replaceChildren(
        ...p.rows.flatMap(([label, value]) => [el('dt', undefined, label), el('dd', undefined, value)]),
      )
      panelNote.textContent = p.note ?? ''
      panelNote.hidden = !p.note
    },
    setSearchMessage(m) {
      msg.textContent = m ?? ''
    },
    destroy() {
      root.remove()
      style.remove()
    },
  }
}
