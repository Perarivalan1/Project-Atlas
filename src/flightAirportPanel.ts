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

const CSS = `
.aap{position:absolute;z-index:8;right:16px;top:16px;width:min(350px,calc(100% - 32px));max-height:calc(100% - 32px);overflow:auto;color:#e9eef3;background:#0e141b;border:1px solid #232d38;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.45);font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;scrollbar-width:none;animation:aap-in .22s ease-out}
.aap::-webkit-scrollbar{display:none}
.aap[hidden],.aap [hidden]{display:none!important}
@keyframes aap-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.aap-head{position:relative;padding:16px 46px 12px 16px;border-bottom:1px solid #1e2832;background:linear-gradient(180deg,#121b25,#0e141b)}
.aap-close{position:absolute;right:10px;top:10px;width:28px;height:28px;border:0;border-radius:50%;background:#18222d;color:#d7e3ec;font-size:17px;line-height:1;cursor:pointer;transition:background .15s}
.aap-close:hover{background:#223040}
.aap-code{display:inline-block;font:600 11px/1 ui-monospace,"SF Mono","JetBrains Mono",Menlo,Consolas,monospace;letter-spacing:.1em;color:#7fe3f5;padding:4px 6px 3px;border:1px solid rgba(127,227,245,.4);border-radius:4px;background:rgba(6,16,26,.7)}
.aap-name{margin-top:8px;font-size:18px;font-weight:700;letter-spacing:-.01em;line-height:1.2}
.aap-place{margin-top:2px;font-size:12px;color:#9fb0be}
.aap-facts{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:8px;font:500 11px/1.3 ui-monospace,"SF Mono",Menlo,Consolas,monospace;color:#7f93a3}
.aap-wx{padding:12px 16px;border-bottom:1px solid #1e2832}
.aap-wxtop{display:flex;align-items:center;gap:8px}
.aap-title{font-size:10.5px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#6f8394}
.aap-cat{margin-left:auto;font:700 10px/1 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.08em;padding:3px 6px;border-radius:4px;color:#06121b}
.aap-cat.VFR{background:#3ddc84}.aap-cat.MVFR{background:#4aa8ff}.aap-cat.IFR{background:#ff5d5d}.aap-cat.LIFR{background:#e040fb}
.aap-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin-top:10px}
.aap-k{font-size:11px;color:#7f93a3}
.aap-v{display:flex;align-items:center;gap:5px;margin-top:1px;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}
.aap-arrow{width:12px;height:12px;flex:none;color:#5ab8f0;transition:transform .6s ease}
.aap-raw{margin-top:10px;font:10px/1.45 ui-monospace,"SF Mono",Menlo,Consolas,monospace;color:#566878;overflow-wrap:anywhere}
.aap-msg{font-size:12px;color:#8da0b0}
.aap-counts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:12px 16px 4px}
.aap-count{padding:8px 6px;border-radius:9px;background:#131b24;text-align:center}
.aap-count b{display:block;font-size:18px;font-variant-numeric:tabular-nums}
.aap-count span{font-size:10.5px;color:#7f93a3}
.aap-tabs{display:flex;gap:4px;padding:10px 16px 0}
.aap-tab{flex:1;border:0;border-radius:8px 8px 0 0;padding:7px 4px;background:none;color:#7f93a3;font:600 11.5px system-ui,sans-serif;cursor:pointer;border-bottom:2px solid #1e2832;transition:color .15s,border-color .15s}
.aap-tab:hover{color:#c4d2dd}
.aap-tab.on{color:#e9f6ff;border-bottom-color:#5ab8f0}
.aap-pane{padding:8px 16px 12px}
.aap-sub{margin:10px 0 4px;font-size:10.5px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#6f8394}
.aap-row{display:grid;grid-template-columns:auto 1fr auto;gap:2px 10px;width:100%;align-items:baseline;padding:7px 8px;margin:0 -8px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .12s}
.aap-row:hover{background:#151f2a}
.aap-row b{font-weight:600}
.aap-row .a{color:#c4d2dd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aap-row .c{font-size:11.5px;color:#8da0b0;text-align:right;white-space:nowrap}
.aap-rwy{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;padding:8px 0;border-bottom:1px solid #18212b}
.aap-rwy:last-child{border-bottom:0}
.aap-rwy b{font:600 13px ui-monospace,"SF Mono",Menlo,Consolas,monospace;letter-spacing:.04em}
.aap-rwy span{font-size:12px;color:#9fb0be;text-align:right}
.aap-foot{padding:0 16px 14px;font-size:10px;color:#566878}
@media(max-width:600px){.aap{left:8px;right:8px;top:auto;bottom:8px;width:auto;max-height:60%}}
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
  panel.append(head, wx, counts, tabs, pane, foot)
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
        keys.wx = keys.pane = ''
        return
      }
      code.textContent = d.code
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
