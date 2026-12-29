// "Live cameras" section for a selected station or airport: nothing is loaded until the button is pressed.
import type { Cam } from './camTypes'

const CSS = `
.acam{margin-top:10px;font:12px/1.4 "Inter",system-ui,sans-serif;color:#e2e8f0}
.acam.acam button,.acam a.acam-btn{display:inline-block;margin:0 6px 6px 0;padding:6px 14px;border:1px solid rgba(127,227,245,.4);border-radius:99px;background:none;color:inherit;font:inherit;text-decoration:none;cursor:pointer}
.acam figure{margin:8px 0}
.acam img,.acam iframe{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;border:0;border-radius:10px;background:#05070c}
.acam figcaption,.acam .acam-note{color:#94a3b8;font-size:11px;margin-top:4px}
.acam a{color:#7dd3fc}
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (text) e.textContent = text
  return e
}

function link(text: string, href: string, className = '') {
  const a = el('a', text)
  a.href = href
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  a.className = className
  return a
}

function figure(cam: Cam) {
  const box = el('figure')
  const img = el('img')
  img.src = cam.image
  img.alt = cam.title
  const open = link('', cam.page)
  open.append(img)
  const age = cam.updated ? Math.max(0, Math.round((Date.now() - Date.parse(cam.updated)) / 60_000)) : undefined
  const caption = el('figcaption', [cam.title, cam.km !== undefined && `${cam.km} km away`, age !== undefined && Number.isFinite(age) && `updated ${age} min ago`].filter(Boolean).join(' · '))
  box.append(open, caption)
  if (cam.live) {
    const watch = el('button', 'Watch live')
    watch.type = 'button'
    watch.onclick = () => {
      const frame = el('iframe')
      frame.src = cam.live!
      frame.title = cam.title
      frame.allow = 'autoplay; fullscreen'
      open.replaceWith(frame)
      watch.remove()
    }
    box.append(watch)
  }
  return box
}

export function cameraSection(place: string, lat: number, lon: number): HTMLElement {
  if (!document.getElementById('acam-css')) {
    const style = el('style', CSS)
    style.id = 'acam-css'
    document.head.append(style)
  }
  const root = el('div')
  root.className = 'acam'
  const button = el('button', 'Live cameras')
  button.type = 'button'
  root.append(button)

  button.onclick = async () => {
    button.disabled = true
    button.textContent = 'Looking for cameras…'
    let body: { available?: boolean; cams?: Cam[]; reason?: string } = { reason: 'Could not reach the camera service.' }
    try {
      body = await (await fetch(`/api/cams?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`)).json()
    } catch {
      // keep the default reason
    }
    const note = (text: string) => {
      const p = el('div', text)
      p.className = 'acam-note'
      return p
    }
    button.disabled = false
    button.textContent = 'Refresh cameras'
    const cams = body.cams ?? []
    const out: HTMLElement[] = [button, link('Search YouTube live', `https://www.youtube.com/results?search_query=${encodeURIComponent(`${place} live camera`)}&sp=EgJAAQ%253D%253D`, 'acam-btn')]
    if (cams.length) {
      const credit = note('Public webcams near this place, not its CCTV. ')
      credit.append(link('Webcams provided by windy.com', 'https://www.windy.com/webcams'))
      out.push(...cams.slice(0, 3).map(figure), credit)
    } else out.push(note(body.available ? 'No public webcam within 10 km of this place.' : (body.reason ?? 'Cameras unavailable.')))
    root.replaceChildren(...out)
  }
  return root
}
