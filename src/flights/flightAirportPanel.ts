// Airport card for ATLAS: weather, nearby traffic, departures/arrivals board and runways.
// Plain DOM inside the map container. All dynamic text goes through textContent.
export interface WeatherView {
  /** flight category: VFR, MVFR, IFR or LIFR */
  category?: string
  temp?: string
  wind?: string
  /** direction the wind blows FROM, to rotate the arrow */
  windFrom?: number
  visibility?: string
  pressure?: string
  clouds?: string
  raw?: string
  age?: string
}

export interface TrafficRow {
  hex: string
  label: string
  /** "Arriving", "Departing", "On ground", "Nearby" */
  status: string
  detail: string
}

export interface BoardRow {
  hex: string
  flight: string
  /** where it is going to / coming from, e.g. "DEL · Delhi" */
  place: string
  status: string
}

export interface AirportCardData {
  lat: number
  lon: number
  code: string
  name: string
  place: string
  facts: string[]
  weather: { state: 'loading' | 'ok' | 'none' | 'error'; message?: string; view?: WeatherView }
  counts: { arriving: number; departing: number; ground: number }
  traffic: TrafficRow[]
  board: { state: 'idle' | 'loading' | 'ok' | 'error'; message?: string; departures: BoardRow[]; arrivals: BoardRow[] }
  runways: Array<{ ends: string; size: string; surface: string }>
  footer: string
}

export interface AirportPanel {
  render(d: AirportCardData | null): void
  destroy(): void
}

import { cameraSection } from '../cameras'

const CSS = `
.aap{position:absolute;z-index:8;right:18px;top:18px;width:min(352px,calc(100% - 36px));max-height:calc(100% - 36px);overflow:auto;
  color:#f1f5f9;background:rgba(8,12,20,.78);backdrop-filter:blur(26px) saturate(160%);-webkit-backdrop-filter:blur(26px) saturate(160%);
  border:1px solid rgba(255,255,255,.09);border-radius:20px;
  box-shadow:0 20px 60px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.05);
  font:13px/1.4 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;scrollbar-width:none;animation:aap-in .26s cubic-bezier(.22,1,.36,1)}
.aap::-webkit-scrollbar{display:none}
.aap[hidden],.aap [hidden]{display:none!important}
@keyframes aap-in{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
.aap-head{position:relative;padding:18px 48px 14px 18px;border-bottom:1px solid rgba(255,255,255,.07);background:linear-gradient(180deg,rgba(255,255,255,.03),transparent)}
.aap-close{position:absolute;right:12px;top:12px;width:30px;height:30px;border:1px solid rgba(255,255,255,.1);border-radius:50%;
  background:rgba(255,255,255,.05);color:#cbd5e1;font-size:17px;line-height:1;cursor:pointer;transition:background .15s}
.aap-close:hover{background:rgba(255,255,255,.12);color:#fff}
.aap-code{display:inline-block;font:600 10.5px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.12em;color:#7dd3fc;
  padding:5px 8px 4px;border:1px solid rgba(56,189,248,.35);border-radius:6px;background:rgba(56,189,248,.1)}
.aap-name{margin-top:9px;font-size:18px;font-weight:700;letter-spacing:-.02em;line-height:1.2;color:#f8fafc}
.aap-place{margin-top:3px;font-size:11.5px;color:#94a3b8}
.aap-facts{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:9px;font:500 10.5px/1.3 "JetBrains Mono",ui-monospace,monospace;color:#64748b}
.aap-wx{padding:14px 18px;border-bottom:1px solid rgba(255,255,255,.07)}
.aap-wxtop{display:flex;align-items:center;gap:8px}
.aap-title{font-size:9.5px;font-weight:600;letter-spacing:.16em;text-transform:uppercase;color:#64748b}
.aap-cat{margin-left:auto;font:700 9.5px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.08em;padding:3px 7px;border-radius:99px;color:#04101a}
.aap-cat.VFR{background:#34d399}.aap-cat.MVFR{background:#38bdf8}.aap-cat.IFR{background:#f87171}.aap-cat.LIFR{background:#e879f9}
.aap-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 14px;margin-top:11px}
.aap-k{font-size:9.5px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#64748b}
.aap-v{display:flex;align-items:center;gap:5px;margin-top:2px;font:600 13.5px "JetBrains Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums;color:#e2e8f0}
.aap-arrow{width:11px;height:11px;flex:none;color:#38bdf8;transition:transform .6s ease}
.aap-raw{margin-top:11px;font:9.5px/1.45 "JetBrains Mono",ui-monospace,monospace;color:#475569;overflow-wrap:anywhere}
.aap-msg{font-size:11.5px;color:#64748b}
.aap-counts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:12px 18px 4px}
.aap-count{padding:9px 6px;border-radius:12px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.05);text-align:center}
.aap-count b{display:block;font:600 18px "JetBrains Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums;color:#f8fafc}
.aap-count span{font-size:9.5px;letter-spacing:.08em;text-transform:uppercase;color:#64748b}
.aap-tabs{display:flex;gap:4px;padding:12px 18px 0}
.aap-tab{flex:1;border:0;border-radius:8px 8px 0 0;padding:8px 4px;background:none;color:#64748b;font:600 11px "Inter",system-ui,sans-serif;letter-spacing:.04em;cursor:pointer;border-bottom:2px solid rgba(255,255,255,.06);transition:color .15s,border-color .15s}
.aap-tab:hover{color:#cbd5e1}
.aap-tab.on{color:#f8fafc;border-bottom-color:#38bdf8}
.aap-pane{padding:10px 18px 14px}
.aap-sub{margin:10px 0 4px;font-size:9.5px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#64748b}
.aap-row{display:grid;grid-template-columns:auto 1fr auto;gap:2px 10px;width:100%;align-items:baseline;padding:8px 10px;margin:0 -10px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .12s}
.aap-row:hover{background:rgba(255,255,255,.05)}
.aap-row b{font:600 12px "JetBrains Mono",ui-monospace,monospace;color:#f1f5f9}
.aap-row .a{color:#cbd5e1;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aap-row .c{font:500 10.5px "JetBrains Mono",ui-monospace,monospace;color:#64748b;text-align:right;white-space:nowrap}
.aap-rwy{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.06)}
.aap-rwy:last-child{border-bottom:0}
.aap-rwy b{font:600 12.5px "JetBrains Mono",ui-monospace,monospace;letter-spacing:.04em;color:#f1f5f9}
.aap-rwy span{font-size:11.5px;color:#94a3b8;text-align:right}
.aap-foot{padding:0 18px 14px;font-size:9.5px;color:#475569}
@media(max-width:640px){.aap{left:8px;right:8px;top:auto;bottom:max(8px,env(safe-area-inset-bottom));width:auto;max-height:60%;border-radius:20px}}
`

const NS = 'http://www.w3.org/2000/svg'
const ARROW = 'M12 2L19 20L12 16L5 20Z'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

function arrow(): SVGSVGElement {
  const s = document.createElementNS(NS, 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('class', 'aap-arrow')
  const p = document.createElementNS(NS, 'path')
  p.setAttribute('d', ARROW)
  p.setAttribute('fill', 'currentColor')
  s.append(p)
  return s
}

export function createAirportPanel(container: HTMLElement, onClose: () => void, onPick: (hex: string) => void): AirportPanel {
  const style = el('style')
  style.textContent = CSS
  document.head.append(style)

  const panel = el('aside', 'aap')
  panel.hidden = true
  panel.setAttribute('aria-label', 'Selected airport')

  const head = el('div', 'aap-head')
  const close = el('button', 'aap-close', '×')
  close.type = 'button'
  close.setAttribute('aria-label', 'Close')
  close.addEventListener('click', onClose)
  const code = el('div', 'aap-code')
  const name = el('div', 'aap-name')
  const place = el('div', 'aap-place')
  const facts = el('div', 'aap-facts')
  head.append(close, code, name, place, facts)

  // weather
  const wx = el('div', 'aap-wx')
  const wxTop = el('div', 'aap-wxtop')
  const wxTitle = el('div', 'aap-title', 'Weather now')
  const wxCat = el('div', 'aap-cat')
  wxTop.append(wxTitle, wxCat)
  const wxBody = el('div')
  wx.append(wxTop, wxBody)

  const counts = el('div', 'aap-counts')
  const cArr = el('div', 'aap-count')
  const cDep = el('div', 'aap-count')
  const cGnd = el('div', 'aap-count')
  const num = (box: HTMLElement, label: string) => {
    const b = el('b', undefined, '0')
    box.append(b, el('span', undefined, label))
    return b
  }
  const nArr = num(cArr, 'Arriving')
  const nDep = num(cDep, 'Departing')
  const nGnd = num(cGnd, 'On ground')
  counts.append(cArr, cDep, cGnd)

  const tabs = el('div', 'aap-tabs')
  const TABS = ['Nearby', 'Board', 'Runways'] as const
  let tab: (typeof TABS)[number] = 'Nearby'
  const tabButtons = TABS.map((t) => {
    const b = el('button', 'aap-tab', t)
    b.type = 'button'
    b.addEventListener('click', () => {
      tab = t
      paintTabs()
    })
    tabs.append(b)
    return b
  })
  const pane = el('div', 'aap-pane')
  const foot = el('div', 'aap-foot')
  const cams = el('div', 'aap-pane')
  cams.style.paddingTop = '2px'
  let camsFor = ''
  panel.append(head, cams, wx, counts, tabs, pane, foot)
  container.append(panel)

  let last: AirportCardData | null = null
  const keys = { wx: '', pane: '' }

  function paintTabs() {
    tabButtons.forEach((b, i) => b.classList.toggle('on', TABS[i] === tab))
    keys.pane = ''
    if (last) paintPane(last)
  }

  function kv(label: string, value: string, windFrom?: number) {
    const box = el('div')
    box.append(el('div', 'aap-k', label))
    const v = el('div', 'aap-v')
    if (windFrom !== undefined) {
      const a = arrow()
      // the wind blows towards the opposite side of where it comes from
      a.style.transform = `rotate(${Math.round(windFrom + 180)}deg)`
      v.append(a)
    }
    v.append(document.createTextNode(value))
    box.append(v)
    return box
  }

  function rows(list: Array<{ hex: string; a: string; b: string; c: string }>, empty: string): HTMLElement[] {
    if (!list.length) return [el('div', 'aap-msg', empty)]
    return list.map((r) => {
      const row = el('button', 'aap-row')
      row.type = 'button'
      row.addEventListener('click', () => onPick(r.hex))
      row.append(el('b', undefined, r.a), el('span', 'a', r.b), el('span', 'c', r.c))
      return row
    })
  }

  function paintWeather(d: AirportCardData) {
    const key = JSON.stringify(d.weather)
    if (key === keys.wx) return
    keys.wx = key
    wxBody.replaceChildren()
    wxCat.hidden = true
    const w = d.weather
    if (w.state !== 'ok' || !w.view) {
      wxBody.append(
        el('div', 'aap-msg', w.state === 'loading' ? 'Loading weather…' : w.state === 'none' ? 'No weather report for this airport' : (w.message ?? 'Weather unavailable')),
      )
      wxBody.style.marginTop = '8px'
      return
    }
    const v = w.view
    wxBody.style.marginTop = ''
    if (v.category) {
      wxCat.hidden = false
      wxCat.className = `aap-cat ${v.category}`
      wxCat.textContent = v.category
    }
    const grid = el('div', 'aap-grid')
    if (v.temp) grid.append(kv('Temperature', v.temp))
    if (v.wind) grid.append(kv('Wind', v.wind, v.windFrom))
    if (v.visibility) grid.append(kv('Visibility', v.visibility))
    if (v.pressure) grid.append(kv('Pressure', v.pressure))
    if (v.clouds) grid.append(kv('Clouds', v.clouds))
    wxBody.append(grid)
    if (v.raw) wxBody.append(el('div', 'aap-raw', `${v.age ? `${v.age} · ` : ''}${v.raw}`))
  }

  function paintPane(d: AirportCardData) {
    let key = ''
    if (tab === 'Nearby') key = JSON.stringify(d.traffic)
    else if (tab === 'Board') key = JSON.stringify(d.board)
    else key = JSON.stringify(d.runways)
    key = `${tab}|${key}`
    if (key === keys.pane) return
    keys.pane = key
    pane.replaceChildren()
    if (tab === 'Nearby') {
      pane.append(
        ...rows(
          d.traffic.map((t) => ({ hex: t.hex, a: t.label, b: t.status, c: t.detail })),
          'No aircraft within 25 nm right now',
        ),
      )
    } else if (tab === 'Board') {
      const b = d.board
      if (b.state === 'loading') pane.append(el('div', 'aap-msg', 'Looking up routes…'))
      else if (b.state === 'error') pane.append(el('div', 'aap-msg', b.message ?? 'Routes unavailable'))
      else {
        pane.append(el('div', 'aap-sub', 'Departures'))
        pane.append(...rows(b.departures.map((r) => ({ hex: r.hex, a: r.flight, b: r.place, c: r.status })), 'None matched right now'))
        pane.append(el('div', 'aap-sub', 'Arrivals'))
        pane.append(...rows(b.arrivals.map((r) => ({ hex: r.hex, a: r.flight, b: r.place, c: r.status })), 'None matched right now'))
        pane.append(el('div', 'aap-msg', 'Only live aircraft whose callsign route matches this airport. Not a full schedule.'))
        ;(pane.lastElementChild as HTMLElement).style.marginTop = '10px'
      }
    } else if (!d.runways.length) {
      pane.append(el('div', 'aap-msg', 'No runway data for this airport'))
    } else {
      for (const r of d.runways) {
        const row = el('div', 'aap-rwy')
        row.append(el('b', undefined, r.ends), el('span', undefined, [r.size, r.surface].filter(Boolean).join(' · ')))
        pane.append(row)
      }
    }
  }

  paintTabs()

  return {
    render(d) {
      last = d
      panel.hidden = d === null
      if (!d) {
        keys.wx = keys.pane = camsFor = ''
        cams.replaceChildren() // drops any playing camera
        return
      }
      code.textContent = d.code
      // the card re-renders often: rebuild the cameras only when the airport changes
      if (camsFor !== d.code) {
        camsFor = d.code
        cams.replaceChildren(cameraSection(`${d.name} airport`, d.lat, d.lon))
      }
      name.textContent = d.name
      place.textContent = d.place
      place.hidden = !d.place
      facts.replaceChildren(...d.facts.map((f) => el('span', undefined, f)))
      paintWeather(d)
      nArr.textContent = String(d.counts.arriving)
      nDep.textContent = String(d.counts.departing)
      nGnd.textContent = String(d.counts.ground)
      paintPane(d)
      foot.textContent = d.footer
    },
    destroy() {
      panel.remove()
      style.remove()
    },
  }
}
