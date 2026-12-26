// Selected-flight card for ATLAS. Plain DOM mounted inside the map container.
// All dynamic text goes through textContent; image URLs are only ever set as img.src.
export interface DetailStat {
  label: string
  value: string
  /** draws a small arrow rotated to this bearing (degrees) next to the value */
  bearing?: number
  /** colours the value: climbing / descending */
  trend?: 'up' | 'down'
}

export interface DetailAirport {
  code: string
  name: string
  city?: string
}

export interface DetailRoute {
  origin: DetailAirport
  destination: DetailAirport
  /** 0..1 share of the route already flown, when it can be worked out */
  progress?: number
  /** e.g. "2,988 nm to go · about 6 h 09 min" */
  remaining?: string
}

export interface DetailData {
  title: string
  subtitle?: string
  /** photos of this exact aircraft or, last, of its type; tried in order */
  photos: Array<{ url: string; label?: string; credit?: string }>
  /** SVG path (64x64 box) of the aircraft silhouette shown when there is no photo */
  silhouette: string
  route?: DetailRoute
  /** shown instead of the route when there isn't one, e.g. "No route on record" */
  routeMissing?: string
  stats: DetailStat[]
  /** one short line, only when there's something worth saying */
  note?: string
  footer: string
}

export interface DetailPanel {
  render(d: DetailData | null): void
  destroy(): void
}

const CSS = `
.afd{position:absolute;z-index:8;right:18px;top:18px;width:min(344px,calc(100% - 36px));max-height:calc(100% - 36px);overflow:auto;
  color:#f1f5f9;background:rgba(8,12,20,.78);backdrop-filter:blur(26px) saturate(160%);-webkit-backdrop-filter:blur(26px) saturate(160%);
  border:1px solid rgba(255,255,255,.09);border-radius:20px;
  box-shadow:0 20px 60px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.05);
  font:13px/1.4 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;scrollbar-width:none;animation:afd-in .26s cubic-bezier(.22,1,.36,1)}
.afd::-webkit-scrollbar{display:none}
.afd[hidden],.afd [hidden]{display:none!important}
@keyframes afd-in{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
.afd-hero{position:relative;height:186px;background:radial-gradient(circle at 50% 45%,#132033,#070b12);overflow:hidden}
.afd-hero img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .4s ease,transform .6s ease}
.afd-hero img.on{opacity:1}
.afd-sil{position:absolute;inset:0;display:grid;place-items:center;color:rgba(148,163,184,.18)}
.afd-sil svg{width:84px;height:84px;transform:rotate(-35deg)}
.afd-shade{position:absolute;inset:0;background:linear-gradient(to top,rgba(8,12,20,.96) 0%,rgba(8,12,20,.42) 45%,rgba(8,12,20,.08) 100%)}
.afd-live{position:absolute;left:14px;top:14px;display:flex;align-items:center;gap:6px;padding:4px 10px 4px 8px;border-radius:99px;
  background:rgba(8,12,20,.65);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.09);
  font:600 10px/1 "Inter",system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#e2e8f0}
.afd-dot{width:6px;height:6px;border-radius:50%;background:#34d399;animation:afd-pulse 1.8s ease-out infinite}
@keyframes afd-pulse{0%{box-shadow:0 0 0 0 rgba(52,211,153,.6)}100%{box-shadow:0 0 0 7px rgba(52,211,153,0)}}
.afd-close{position:absolute;right:12px;top:12px;width:30px;height:30px;border:1px solid rgba(255,255,255,.1);border-radius:50%;
  background:rgba(8,12,20,.65);backdrop-filter:blur(12px);color:#e2e8f0;font-size:17px;line-height:1;cursor:pointer;transition:background .15s,transform .15s}
.afd-close:hover{background:rgba(15,23,42,.92);transform:scale(1.04)}
.afd-tag{position:absolute;right:14px;bottom:62px;padding:3px 9px;border-radius:99px;background:rgba(8,12,20,.72);
  border:1px solid rgba(255,255,255,.08);font-size:9.5px;letter-spacing:.06em;text-transform:uppercase;color:#cbd5e1}
.afd-id{position:absolute;left:16px;right:16px;bottom:14px}
.afd-title{font-size:24px;font-weight:700;letter-spacing:-.025em;line-height:1.1;color:#f8fafc}
.afd-sub{font-size:11.5px;color:#94a3b8;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.afd-body{padding:16px 16px 14px}
.afd-route{display:grid;grid-template-columns:auto 1fr auto;column-gap:14px;align-items:center}
.afd-code{font:700 20px/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.02em;color:#f8fafc}
.afd-code:last-of-type{text-align:right}
.afd-track{position:relative;height:1.5px;border-radius:2px;background:rgba(255,255,255,.12)}
.afd-fill{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:2px;background:linear-gradient(90deg,#38bdf8,#7dd3fc);transition:width .8s cubic-bezier(.22,1,.36,1)}
.afd-plane{position:absolute;top:50%;left:0;width:15px;height:15px;margin:-7.5px 0 0 -7.5px;color:#e0f2fe;transition:left .8s cubic-bezier(.22,1,.36,1)}
.afd-plane svg{display:block;width:100%;height:100%;transform:rotate(90deg);filter:drop-shadow(0 0 6px rgba(56,189,248,.65))}
.afd-names{display:grid;grid-template-columns:1fr 1fr;column-gap:12px;margin-top:6px;font-size:10.5px;color:#64748b}
.afd-names div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.afd-names div:last-child{text-align:right}
.afd-remaining{margin-top:10px;font:500 11px "JetBrains Mono",ui-monospace,monospace;color:#94a3b8}
.afd-missing{font-size:11.5px;color:#64748b}
.afd-stats{display:grid;grid-template-columns:1fr 1fr;gap:14px 16px;margin-top:16px;padding-top:16px;border-top:1px solid rgba(255,255,255,.07)}
.afd-label{font-size:9.5px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#64748b}
.afd-value{display:flex;align-items:center;gap:5px;margin-top:3px;font:600 13.5px/1.2 "JetBrains Mono",ui-monospace,monospace;color:#e2e8f0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.afd-value.up{color:#4ade80}
.afd-value.down{color:#fb923c}
.afd-arrow{width:11px;height:11px;flex:none;color:#38bdf8;transition:transform .6s ease}
.afd-note{margin-top:14px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.05);font-size:10.5px;color:#7a8aa3}
.afd-foot{margin-top:12px;font-size:9.5px;letter-spacing:.03em;color:#475569}
@media(max-width:640px){
  .afd{left:8px;right:8px;top:auto;bottom:max(8px,env(safe-area-inset-bottom));width:auto;max-height:52%;border-radius:20px}
  .afd-hero{height:132px}
  .afd-title{font-size:20px}
  .afd-body{padding:14px 14px 12px}
  .afd-stats{gap:10px 14px;margin-top:12px;padding-top:12px}
}
`

const NS = 'http://www.w3.org/2000/svg'
const svg = (viewBox: string, path: string) => {
  const el = document.createElementNS(NS, 'svg')
  el.setAttribute('viewBox', viewBox)
  const p = document.createElementNS(NS, 'path')
  p.setAttribute('d', path)
  p.setAttribute('fill', 'currentColor')
  el.append(p)
  return el
}
const PLANE = 'M32 3C34 3 35.5 7 35.5 12L35.5 24L58 40L58 45L35.5 38L35.5 50L42 55L42 60L32 57L22 60L22 55L28.5 50L28.5 38L6 45L6 40L28.5 24L28.5 12C28.5 7 30 3 32 3Z'
const ARROW = 'M12 2L19 20L12 16L5 20Z'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export function createDetailPanel(container: HTMLElement, onClose: () => void, onPhotosFailed?: () => void): DetailPanel {
  const style = el('style')
  style.textContent = CSS
  const panel = el('aside', 'afd')
  panel.setAttribute('aria-label', 'Selected flight')
  panel.hidden = true

  // hero
  const hero = el('div', 'afd-hero')
  const img = el('img')
  img.alt = ''
  img.referrerPolicy = 'no-referrer'
  const sil = el('div', 'afd-sil')
  const shade = el('div', 'afd-shade')
  const live = el('div', 'afd-live')
  live.append(el('span', 'afd-dot'), 'Live')
  const close = el('button', 'afd-close', '×')
  close.type = 'button'
  close.setAttribute('aria-label', 'Close')
  close.addEventListener('click', onClose)
  const tag = el('div', 'afd-tag')
  const id = el('div', 'afd-id')
  const title = el('div', 'afd-title')
  const sub = el('div', 'afd-sub')
  id.append(title, sub)
  hero.append(sil, img, shade, live, close, tag, id)

  // body
  const body = el('div', 'afd-body')
  const routeBox = el('div')
  const stats = el('div', 'afd-stats')
  const note = el('div', 'afd-note')
  const foot = el('div', 'afd-foot')
  body.append(routeBox, stats, note, foot)
  panel.append(hero, body)
  container.append(style, panel)

  // route widgets are built once and updated in place so the progress bar can animate
  const codeA = el('div', 'afd-code')
  const codeB = el('div', 'afd-code')
  const track = el('div', 'afd-track')
  const fill = el('div', 'afd-fill')
  const plane = el('div', 'afd-plane')
  plane.append(svg('0 0 64 64', PLANE))
  track.append(fill, plane)
  const row = el('div', 'afd-route')
  row.append(codeA, track, codeB)
  const names = el('div', 'afd-names')
  const nameA = el('div')
  const nameB = el('div')
  names.append(nameA, nameB)
  const remaining = el('div', 'afd-remaining')
  const missing = el('div', 'afd-missing')
  routeBox.append(row, names, remaining, missing)

  // photo candidates, tried in order
  let footBase = ''
  const showFooter = () => {
    const credit = img.classList.contains('on') ? photos[index]?.credit : undefined
    foot.textContent = credit ? `${footBase} · Photo: ${credit}` : footBase
  }
  let photos: DetailData['photos'] = []
  let photoKey = '\0'
  let index = 0
  function tryPhoto() {
    const p = photos[index]
    if (!p) {
      img.classList.remove('on')
      img.removeAttribute('src')
      tag.hidden = true
      onPhotosFailed?.()
      return
    }
    img.classList.remove('on')
    showFooter()
    img.src = p.url
  }
  img.addEventListener('load', () => {
    img.classList.add('on')
    const label = photos[index]?.label
    tag.textContent = label ?? ''
    tag.hidden = !label
    showFooter()
  })
  img.addEventListener('error', () => {
    index++
    tryPhoto()
  })

  let statsKey = ''
  let silPath = ''

  return {
    render(d) {
      panel.hidden = d === null
      if (!d) {
        photoKey = '\0'
        photos = []
        img.removeAttribute('src')
        return
      }
      title.textContent = d.title
      sub.textContent = d.subtitle ?? ''
      sub.hidden = !d.subtitle

      if (d.silhouette !== silPath) {
        silPath = d.silhouette
        sil.replaceChildren(svg('0 0 64 64', d.silhouette))
      }
      const key = d.photos.map((p) => p.url).join('|')
      if (key !== photoKey) {
        // a list that only gained entries at the end (the type photo) carries on where it was
        const extended = photoKey !== '\0' && photoKey !== '' && key.startsWith(`${photoKey}|`)
        const oldLength = photos.length
        photoKey = key
        photos = d.photos
        if (!extended) {
          index = 0
          tryPhoto()
        } else if (!img.classList.contains('on') && index >= oldLength) tryPhoto()
      }

      if (d.route) {
        row.hidden = names.hidden = false
        missing.hidden = true
        codeA.textContent = d.route.origin.code
        codeB.textContent = d.route.destination.code
        nameA.textContent = [d.route.origin.city, d.route.origin.name].filter(Boolean)[0] ?? ''
        nameB.textContent = [d.route.destination.city, d.route.destination.name].filter(Boolean)[0] ?? ''
        const pct = d.route.progress === undefined ? 0 : Math.max(0, Math.min(1, d.route.progress)) * 100
        fill.style.width = `${pct}%`
        plane.style.left = `${pct}%`
        plane.hidden = d.route.progress === undefined
        remaining.textContent = d.route.remaining ?? ''
        remaining.hidden = !d.route.remaining
      } else {
        row.hidden = names.hidden = remaining.hidden = true
        missing.hidden = !d.routeMissing
        missing.textContent = d.routeMissing ?? ''
      }

      const sKey = JSON.stringify(d.stats)
      if (sKey !== statsKey) {
        statsKey = sKey
        stats.replaceChildren(
          ...d.stats.map((s) => {
            const cell = el('div')
            const value = el('div', `afd-value${s.trend ? ` ${s.trend}` : ''}`)
            if (s.bearing !== undefined) {
              const a = svg('0 0 24 24', ARROW)
              a.setAttribute('class', 'afd-arrow')
              a.style.transform = `rotate(${s.bearing}deg)`
              value.append(a)
            }
            value.append(s.value)
            cell.append(el('div', 'afd-label', s.label), value)
            return cell
          }),
        )
      }
      note.textContent = d.note ?? ''
      note.hidden = !d.note
      footBase = d.footer
      showFooter()
    },
    destroy() {
      panel.remove()
      style.remove()
    },
  }
}
