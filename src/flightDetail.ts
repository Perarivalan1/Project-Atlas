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
.afd{position:absolute;z-index:8;right:16px;top:16px;width:min(340px,calc(100% - 32px));max-height:calc(100% - 32px);overflow:auto;color:#e9eef3;background:#0e141b;border:1px solid #232d38;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.45);font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;scrollbar-width:none;animation:afd-in .22s ease-out}
.afd::-webkit-scrollbar{display:none}
.afd[hidden],.afd [hidden]{display:none!important}
@keyframes afd-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.afd-hero{position:relative;height:160px;background:#141c25;overflow:hidden}
.afd-hero img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .35s}
.afd-hero img.on{opacity:1}
.afd-sil{position:absolute;inset:0;display:grid;place-items:center;color:#2a3948}
.afd-sil svg{width:84px;height:84px;transform:rotate(-35deg)}
.afd-shade{position:absolute;inset:0;background:linear-gradient(to top,rgba(14,20,27,.96) 0%,rgba(14,20,27,.55) 42%,rgba(14,20,27,0) 75%)}
.afd-live{position:absolute;left:12px;top:12px;display:flex;align-items:center;gap:6px;padding:3px 9px 3px 8px;border-radius:99px;background:rgba(10,15,21,.72);font-size:11px;font-weight:600;color:#d7e3ec}
.afd-dot{width:7px;height:7px;border-radius:50%;background:#3ddc84;animation:afd-pulse 1.8s ease-out infinite}
@keyframes afd-pulse{0%{box-shadow:0 0 0 0 rgba(61,220,132,.55)}100%{box-shadow:0 0 0 7px rgba(61,220,132,0)}}
.afd-close{position:absolute;right:10px;top:10px;width:28px;height:28px;border:0;border-radius:50%;background:rgba(10,15,21,.72);color:#d7e3ec;font-size:17px;line-height:1;cursor:pointer;transition:background .15s}
.afd-close:hover{background:rgba(10,15,21,.95)}
.afd-3d{position:absolute;left:12px;top:40px;display:flex;align-items:center;gap:6px;padding:4px 10px 4px 8px;border:1px solid rgba(127,227,245,.45);border-radius:99px;background:rgba(6,18,28,.72);color:#8fefff;font:600 11px/1 system-ui,sans-serif;letter-spacing:.04em;cursor:pointer;transition:background .15s,box-shadow .15s}
.afd-3d:hover{background:rgba(10,30,44,.95);box-shadow:0 0 14px rgba(127,227,245,.35)}
.afd-3d svg{width:13px;height:13px}
.afd-tag{position:absolute;right:12px;bottom:58px;padding:2px 8px;border-radius:99px;background:rgba(10,15,21,.72);font-size:10px;color:#b8c7d3}
.afd-id{position:absolute;left:14px;right:14px;bottom:11px}
.afd-title{font-size:22px;font-weight:700;letter-spacing:-.01em;line-height:1.15}
.afd-sub{font-size:12px;color:#aab9c5;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.afd-body{padding:14px 14px 12px}
.afd-route{display:grid;grid-template-columns:auto 1fr auto;column-gap:12px;align-items:center}
.afd-code{font-size:20px;font-weight:700;letter-spacing:.01em}
.afd-code:last-of-type{text-align:right}
.afd-track{position:relative;height:2px;border-radius:2px;background:#26323e}
.afd-fill{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:2px;background:#5ab8f0;transition:width .8s ease}
.afd-plane{position:absolute;top:50%;left:0;width:16px;height:16px;margin:-8px 0 0 -8px;color:#e9f6ff;transition:left .8s ease}
.afd-plane svg{display:block;width:100%;height:100%;transform:rotate(90deg);filter:drop-shadow(0 0 2px #0e141b)}
.afd-names{display:grid;grid-template-columns:1fr 1fr;column-gap:12px;margin-top:3px;font-size:11px;color:#8da0b0}
.afd-names div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.afd-names div:last-child{text-align:right}
.afd-remaining{margin-top:10px;font-size:12px;color:#c4d2dd}
.afd-missing{font-size:12px;color:#8da0b0}
.afd-stats{display:grid;grid-template-columns:1fr 1fr;gap:12px 16px;margin-top:14px;padding-top:14px;border-top:1px solid #1e2832}
.afd-label{font-size:11px;color:#7f93a3}
.afd-value{display:flex;align-items:center;gap:5px;margin-top:1px;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.afd-value.up{color:#5fd897}
.afd-value.down{color:#f2a65a}
.afd-arrow{width:12px;height:12px;flex:none;color:#5ab8f0;transition:transform .6s ease}
.afd-note{margin-top:12px;font-size:11px;color:#8da0b0}
.afd-foot{margin-top:12px;font-size:10px;color:#566878}
@media(max-width:600px){.afd{left:8px;right:8px;top:auto;bottom:8px;width:auto;max-height:55%}.afd-hero{height:110px}}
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

export function createDetailPanel(container: HTMLElement, onClose: () => void, onPhotosFailed?: () => void, onImmersive?: () => void): DetailPanel {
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
  const hologram = el('button', 'afd-3d')
  hologram.type = 'button'
  hologram.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/></svg>'
  hologram.append('3D hologram')
  hologram.hidden = !onImmersive
  hologram.addEventListener('click', () => onImmersive?.())
  hero.append(sil, img, shade, live, hologram, close, tag, id)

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
