// Railway stations on the map: dots by importance, names as HTML labels (the map style has no font glyphs).
import { Marker, type Map as MapLibreMap, type Point } from 'maplibre-gl'
import type { TrainData } from './sim'

const SRC = 'train-stations'
/** [rank, first zoom shown, minimum scheduled halts] */
const TIERS: Array<[rank: number, zoom: number, halts: number]> = [
  [0, 3, 300], // major stations: all dots show as soon as India is in view
  [1, 3, 100],
  [2, 8, 25],
  [3, 10, 0],
]
const MAX_LABELS = 40

export function createStationLayer(map: MapLibreMap, data: TrainData, open: (station: number) => void) {
  // importance = how many trains halt there
  const halts = new Array<number>(data.stations.length).fill(0)
  for (const [, , , , segs] of data.trains) {
    halts[data.segments[segs[0]][0]]++
    for (const id of segs) halts[data.segments[id][data.segments[id].length - 1]]++
  }
  const rank = halts.map((n) => TIERS.find(([, , min]) => n >= min)![0])
  const byImportance = data.stations.map((_, i) => i).sort((a, b) => halts[b] - halts[a])

  map.addSource(SRC, {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: data.stations.map((s, i) => ({
        type: 'Feature',
        properties: { index: i, rank: rank[i] },
        geometry: { type: 'Point', coordinates: [s[2], s[3]] },
      })),
    },
  })
  const layers = TIERS.map(([r, minzoom]) => {
    const id = `${SRC}-${r}`
    map.addLayer(
      {
        id, type: 'circle', source: SRC, minzoom, filter: ['==', ['get', 'rank'], r],
        paint: { 'circle-radius': 4.5 - r * 0.6, 'circle-color': '#fbbf24', 'circle-stroke-color': '#020a14', 'circle-stroke-width': 1.2 },
      },
      map.getLayer('trains-dots') ? 'trains-dots' : undefined, // trains stay on top
    )
    return id
  })

  const labels = new Map<number, Marker>()
  function relabel() {
    const zoom = map.getZoom()
    const shown = map.getPitch() > 45 ? [] : TIERS.filter(([, z]) => zoom >= z).map(([r]) => r)
    const keep = new Set<number>()
    if (shown.length) {
      const bounds = map.getBounds()
      const taken: Point[] = []
      for (const i of byImportance) {
        if (keep.size >= MAX_LABELS) break
        const [code, name, lon, lat] = data.stations[i]
        if (!shown.includes(rank[i]) || !bounds.contains([lon, lat])) continue
        const at = map.project([lon, lat])
        if (taken.some((p) => Math.abs(p.x - at.x) < 180 && Math.abs(p.y - at.y) < 20)) continue
        taken.push(at)
        keep.add(i)
        if (labels.has(i)) continue
        const el = document.createElement('div')
        el.className = 'atr-station'
        el.textContent = zoom >= 8 ? `${name} (${code})` : name
        el.onclick = (e) => {
          e.stopPropagation()
          open(i)
        }
        labels.set(i, new Marker({ element: el, anchor: 'left', offset: [8, 0] }).setLngLat([lon, lat]).addTo(map))
      }
    }
    for (const [i, m] of labels) {
      if (keep.has(i)) continue
      m.remove()
      labels.delete(i)
    }
  }

  // throttled, not debounced: a followed train moves the camera every frame
  let timer: number | undefined
  const schedule = () => {
    timer ??= window.setTimeout(() => {
      timer = undefined
      relabel()
    }, 350)
  }
  map.on('move', schedule)
  relabel()

  return {
    hitAt(point: Point): number | undefined {
      const hit = map.queryRenderedFeatures([[point.x - 7, point.y - 7], [point.x + 7, point.y + 7]], { layers: layers.filter((id) => map.getLayer(id)) })[0]
      return hit ? Number(hit.properties.index) : undefined
    },
    destroy() {
      window.clearTimeout(timer)
      for (const m of labels.values()) m.remove()
      labels.clear()
      if (!map.style) return
      map.off('move', schedule)
      for (const id of layers) if (map.getLayer(id)) map.removeLayer(id)
      if (map.getSource(SRC)) map.removeSource(SRC)
    },
  }
}
