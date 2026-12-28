// Flight controls for ATLAS:
//   - Standalone search bar (top-left below the ATLAS wordmark)
//   - Standalone layers/toggles dock (bottom-left)
// Plain DOM mounted inside the map container.
import { options } from '../core/engine3d'
export type Dot = 'green' | 'yellow' | 'red' | 'grey'

export interface HudState {
  enabled: boolean
  airportsAll: boolean
  weatherOn: boolean
  satsOn: boolean
  dot: Dot
  text: string
  count: number
  shown: number
  updated: string | null
  note: string | null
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
  onToggleAirports(on: boolean): void
  onToggleWeather(on: boolean): void
  onToggleSatellites(on: boolean): void
  onSearch(q: string): void
  onClose(): void
}

const CSS = `
/* Standalone floating search bar */
.atlas-search{position:absolute;left:22px;top:64px;z-index:6;width:min(268px,calc(100vw - 170px));
  font:12px/1.4 "Inter",system-ui,-apple-system,sans-serif}
.atlas-search *{box-sizing:border-box}
.atlas-search form{position:relative;display:flex;align-items:center}
.atlas-search svg{position:absolute;left:12px;width:13px;height:13px;color:#64748b;pointer-events:none}
.atlas-search input{width:100%;height:36px;border-radius:99px;border:1px solid rgba(255,255,255,.09);
  background:rgba(8,12,20,.72);backdrop-filter:blur(22px) saturate(150%);-webkit-backdrop-filter:blur(22px) saturate(150%);
  color:#f1f5f9;padding:0 14px 0 34px;font:500 11.5px "Inter",system-ui,sans-serif;letter-spacing:.03em;text-transform:uppercase;
  box-shadow:0 8px 28px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.04);transition:border-color .18s ease,background .18s ease}
.atlas-search input:focus{border-color:rgba(56,189,248,.5);background:rgba(10,16,28,.86);outline:none}
.atlas-search input::placeholder{text-transform:none;letter-spacing:0;color:#64748b}
.atlas-search .af-msg{margin:6px 0 0 12px;font-size:10.5px;color:#fbbf24;text-shadow:0 1px 4px rgba(0,0,0,.9)}

/* Standalone layer toggles dock */
.atlas-flights{position:absolute;left:22px;bottom:20px;z-index:5;width:min(212px,calc(100vw - 88px));
  display:flex;flex-direction:column;gap:8px;font:12px/1.4 "Inter",system-ui,-apple-system,sans-serif;color:#94a3b8}
.atlas-flights *{box-sizing:border-box}
.atlas-flights .af-card{background:rgba(8,12,20,.72);backdrop-filter:blur(22px) saturate(150%);-webkit-backdrop-filter:blur(22px) saturate(150%);
  border:1px solid rgba(255,255,255,.09);border-radius:16px;padding:11px 13px;
  box-shadow:0 12px 36px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.04)}
.atlas-flights .af-head-lbl{font-size:9px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:#64748b;margin-bottom:8px}
.atlas-flights button.af-head-lbl{display:block;width:100%;padding:0;border:0;background:none;text-align:left;font-family:inherit}
.atlas-flights .af-toggles{display:flex;flex-direction:column;gap:7px}
.atlas-flights .af-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.atlas-flights .af-title{font-size:11px;font-weight:500;letter-spacing:.03em;color:#e2e8f0}
.atlas-flights .af-switch{width:32px;height:17px;border-radius:99px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);
  position:relative;cursor:pointer;padding:0;transition:background .18s ease,border-color .18s ease}
.atlas-flights .af-switch::after{content:"";position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;
  background:#64748b;transition:transform .2s cubic-bezier(.22,1,.36,1),background .18s ease}
.atlas-flights .af-switch[aria-checked=true]{background:rgba(56,189,248,.22);border-color:rgba(56,189,248,.5)}
.atlas-flights .af-switch[aria-checked=true]::after{transform:translateX(15px);background:#7dd3fc}
.atlas-flights .af-switch:focus-visible,.atlas-search input:focus-visible,.atlas-flights .af-close:focus-visible{outline:2px solid #38bdf8;outline-offset:2px}
.atlas-flights .af-divider{height:1px;background:rgba(255,255,255,.07);margin:9px 0 7px}
.atlas-flights .af-status{display:flex;align-items:center;gap:6px;font-size:10.5px;color:#cbd5e1}
.atlas-flights .af-dot{width:6px;height:6px;border-radius:50%;flex:none;background:#64748b}
.atlas-flights .af-dot[data-dot=green]{background:#34d399;box-shadow:0 0 8px rgba(52,211,153,.75)}
.atlas-flights .af-dot[data-dot=yellow]{background:#fbbf24;box-shadow:0 0 8px rgba(251,191,36,.7)}
.atlas-flights .af-dot[data-dot=red]{background:#f87171;box-shadow:0 0 8px rgba(248,113,113,.7)}
.atlas-flights .af-meta{margin-top:3px;font:10px/1.45 "JetBrains Mono",ui-monospace,monospace;color:#64748b;font-variant-numeric:tabular-nums;white-space:pre-line}
.atlas-flights .af-foot{margin-top:6px;font-size:9px;letter-spacing:.03em;color:#475569}
.atlas-flights .af-foot a{color:#64748b;text-decoration:none}
.atlas-flights .af-foot a:hover{color:#94a3b8}
.atlas-flights .af-close{background:none;border:0;color:#64748b;font-size:18px;line-height:1;cursor:pointer;padding:0 2px}
.atlas-flights .af-close:hover{color:#e2e8f0}
.atlas-flights .af-h{font-size:14px;color:#f1f5f9;letter-spacing:.04em;font-weight:600}
.atlas-flights dl{margin:8px 0 0;display:grid;grid-template-columns:auto 1fr;gap:3px 12px}
.atlas-flights dt{color:#64748b}
.atlas-flights dd{margin:0;color:#e2e8f0;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.atlas-flights .af-note{margin-top:5px;font-size:10px;color:#64748b}
.atlas-flight-tip .maplibregl-popup-content{background:rgba(8,12,20,.88);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  color:#e2e8f0;border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:7px 10px;
  font:500 11.5px/1.45 "JetBrains Mono",ui-monospace,monospace;white-space:pre-line;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.45)}
.atlas-flight-tip .maplibregl-popup-tip{display:none}
@media(max-width:640px){
  .atlas-search{left:12px;top:max(54px,calc(env(safe-area-inset-top) + 46px));width:calc(100vw - 24px)}
  .atlas-search input{font-size:16px;height:40px}
  .atlas-flights{left:12px;bottom:max(14px,env(safe-area-inset-bottom));width:168px}
  .atlas-flights .af-card{padding:9px 11px;border-radius:14px}
  .atlas-flights .af-meta,.atlas-flights .af-foot{display:none}
  .atlas-flights button.af-head-lbl{min-height:28px;margin:0;cursor:pointer}
  .atlas-flights button.af-head-lbl::after{content:" +"}
  .atlas-flights .open button.af-head-lbl::after{content:" −"}
  .atlas-flights .af-layers:not(.open)>:not(.af-head-lbl){display:none}
  .atlas-flights .af-toggles{gap:14px;margin-top:8px}
  .atlas-views{max-width:calc(100vw - 16px)}
  .atlas-views button{padding:10px 9px!important;min-width:34px}
  /* an open flight or airport card takes the screen: clear the other controls away */
  .maplibregl-map:has(.afd:not([hidden]),.aap:not([hidden])) :is(.atlas-search,.atlas-flights){display:none}
}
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
  document.head.append(style)

  // --- Standalone Search Bar ---
  const searchWrap = el('div', 'atlas-search')
  const form = el('form')
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('fill', 'none')
  icon.setAttribute('stroke', 'currentColor')
  icon.setAttribute('stroke-width', '2')
  icon.setAttribute('stroke-linecap', 'round')
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  circle.setAttribute('cx', '11')
  circle.setAttribute('cy', '11')
  circle.setAttribute('r', '7')
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', 'm20 20-3.5-3.5')
  icon.append(circle, line)

  const input = el('input')
  input.type = 'search'
  input.placeholder = 'Search flight, hex or airport'
  input.setAttribute('aria-label', 'Search aircraft or airport')
  input.autocomplete = 'off'
  input.maxLength = 20
  form.append(icon, input)
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    h.onSearch(input.value)
  })
  const msg = el('div', 'af-msg')
  searchWrap.append(form, msg)

  // --- Standalone Toggles Dock ---
  const root = el('div', 'atlas-flights')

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

  const card = el('div', 'af-card')
  card.classList.add('af-layers')
  const layersBtn = el('button', 'af-head-lbl', 'Layers')
  layersBtn.type = 'button'
  layersBtn.setAttribute('aria-expanded', 'false') // only collapses on phones
  layersBtn.addEventListener('click', () => layersBtn.setAttribute('aria-expanded', String(card.classList.toggle('open'))))
  card.append(layersBtn)

  const makeRow = (label: string, aria: string, initial: boolean, onClick: (next: boolean) => void) => {
    const row = el('div', 'af-row')
    const sw = el('button', 'af-switch')
    sw.type = 'button'
    sw.setAttribute('role', 'switch')
    sw.setAttribute('aria-label', aria)
    sw.setAttribute('aria-checked', String(initial))
    sw.addEventListener('click', () => onClick(sw.getAttribute('aria-checked') !== 'true'))
    row.append(el('div', 'af-title', label), sw)
    return { row, sw }
  }

  const flightsSw = makeRow('Flights', 'Show live flights', true, (n) => h.onToggle(n))
  const airportsSw = makeRow('Airports', 'Show all airports', false, (n) => h.onToggleAirports(n))
  const weatherSw = makeRow('Weather', 'Show live weather', false, (n) => h.onToggleWeather(n))
  const satsSw = makeRow('Satellites', 'Show live satellites', false, (n) => h.onToggleSatellites(n))

  const linesSw = makeRow('Altitude lines', 'Show altitude lines in 3D', options.altitudeLines, (n) => {
    options.altitudeLines = n
    linesSw.sw.setAttribute('aria-checked', String(n))
  })

  const toggles = el('div', 'af-toggles')
  toggles.append(flightsSw.row, airportsSw.row, weatherSw.row, satsSw.row, linesSw.row)

  const divider = el('div', 'af-divider')
  const status = el('div', 'af-status')
  const dot = el('span', 'af-dot')
  dot.dataset.dot = 'grey'
  const statusText = el('span')
  status.append(dot, statusText)
  const meta = el('div', 'af-meta')
  const foot = el('div', 'af-foot')
  foot.append('Feed: ')
  const link = el('a', undefined, 'OpenSky')
  link.href = 'https://opensky-network.org'
  link.target = '_blank'
  link.rel = 'noreferrer'
  foot.append(link)

  card.append(toggles, divider, status, meta, foot)
  root.append(panel, card)
  container.append(searchWrap, root)

  return {
    setState(s) {
      flightsSw.sw.setAttribute('aria-checked', String(s.enabled))
      airportsSw.sw.setAttribute('aria-checked', String(s.airportsAll))
      weatherSw.sw.setAttribute('aria-checked', String(s.weatherOn))
      satsSw.sw.setAttribute('aria-checked', String(s.satsOn))
      dot.dataset.dot = s.dot
      statusText.textContent = s.text
      meta.textContent = !s.enabled || !s.updated ? '' : `${s.count.toLocaleString()} live · ${s.shown.toLocaleString()} in view`
      if (s.source && link.textContent !== s.source) {
        link.textContent = s.source
        link.href = s.source.includes('adsb.fi') ? 'https://adsb.fi' : s.source.includes('OpenSky') ? 'https://opensky-network.org' : 'https://adsb.lol'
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
      searchWrap.remove()
      root.remove()
      style.remove()
    },
  }
}
