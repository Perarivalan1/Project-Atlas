
import { useCallback, useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import { setWorkerUrl } from 'maplibre-gl'
import maplibreWorker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { nightImage, NIGHT_CORNERS } from './night'
import { GLOBE_DEFAULTS, globeStyle, NIGHT_LAYER, NIGHT_SOURCE, RELIEF_LAYER, TERRAIN_SOURCE } from './style'

export interface GlobeView {
  lng: number
  lat: number
  zoom: number
  bearing: number
}

const ROTATE_DEG_PER_SEC = 4
const TERRAIN_EXAGGERATION = 1 // true to life
const NIGHT_REFRESH_MS = 60_000 // the edge of night moves a quarter of a degree a minute
// 3D terrain only where it helps: further out it cannot be seen, and closer in the coarse height
// data bends runways and roads and costs many frames
const TERRAIN_MIN_ZOOM = 6
const TERRAIN_MAX_ZOOM = 11.5
// the idle spin moves under a pixel per frame at this rate, at half the cost of 60 fps
const SPIN_FRAME_MS = 1000 / 30 - 2

/** Owns the MapLibre globe instance, terrain, auto-rotation and view state. */
export function useGlobe() {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)

  const rotatingRef = useRef(true)

  const viewRef = useRef({
    lng: GLOBE_DEFAULTS.center[0],
    lat: GLOBE_DEFAULTS.center[1],
    zoom: GLOBE_DEFAULTS.zoom,
  })

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [rotating, setRotatingState] = useState(true)
  const [traffic, setTraffic] = useState<'flights' | 'trains'>('flights')
  const [mapLoaded, setMapLoaded] = useState(false)
  const [worldMode, setWorldModeState] = useState<'globe' | 'map'>('globe')

  const [dayNight, setDayNight] = useState(true)
  const [relief, setRelief] = useState(false)

  const [view, setView] = useState<GlobeView>({
    lng: GLOBE_DEFAULTS.center[0],
    lat: GLOBE_DEFAULTS.center[1],
    zoom: GLOBE_DEFAULTS.zoom,
    bearing: 0,
  })

  const setRotating = useCallback((on: boolean) => {
    rotatingRef.current = on
    setRotatingState(on)
  }, [])

  const setWorldMode = useCallback((mode: 'globe' | 'map') => {
    setWorldModeState(mode)
    const map = mapRef.current
    if (!map) return
    if (mode === 'map') {
      rotatingRef.current = false
      setRotatingState(false)
      map.setProjection({ type: 'mercator' })
      map.easeTo({ pitch: 0, bearing: 0, duration: 500 })
    } else {
      map.setProjection({ type: 'globe' })
    }
  }, [])

  useEffect(() => {
    if (!containerRef.current) return

    let disposed = false
    let raf = 0
    let last = performance.now()

    setWorkerUrl(maplibreWorker)
    // download the flight layer alongside the first map tiles instead of after them
    void import('../flights/flights').catch(() => undefined) // the layer effect reports a failure

    const map = new maplibregl.Map({
      container: containerRef.current,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 1.75), // crisp globe rendering without overtaxing 3x phones
      style: globeStyle(nightImage(Date.now())),
      center: GLOBE_DEFAULTS.center,
      zoom: GLOBE_DEFAULTS.zoom,
      minZoom: GLOBE_DEFAULTS.minZoom,
      maxZoom: GLOBE_DEFAULTS.maxZoom,
      maxPitch: 85, // tilt low enough to see aircraft from the side and from underneath
      attributionControl: { compact: true },
      canvasContextAttributes: { antialias: true }, // smooth model edges
      pitchWithRotate: true,
      dragRotate: true,
    })

    mapRef.current = map

    // 3D terrain only when close enough to see it. A locked 3D view manages terrain itself.
    const syncTerrain = () => {
      if (disposed || map.getLayer('atlas-hologram') || map.getLayer('atlas-train-hologram')) return
      const want = map.getZoom() >= TERRAIN_MIN_ZOOM && map.getZoom() < TERRAIN_MAX_ZOOM
      if (want === Boolean(map.getTerrain())) return
      try {
        map.setTerrain(want ? { source: TERRAIN_SOURCE, exaggeration: TERRAIN_EXAGGERATION } : null)
      } catch (err) {
        console.error('[ATLAS] Terrain change failed:', err)
      }
    }
    map.on('moveend', syncTerrain)

    // Flights or trains are mounted by the effect below, once the map has loaded.
    map.on('load', () => {
      if (disposed) return

      syncTerrain()
      setMapLoaded(true)
    })

    map.on('style.load', () => {
      if (disposed) return

      setStatus('ready')
      setError('')
    })

    map.on('error', (e) => {
      if (disposed) return

      console.error('[ATLAS] Map error:', e.error)

      // Individual tile failures should not mark the entire globe as broken.
      if (!(e as { sourceId?: string }).sourceId && !map.isStyleLoaded()) {
        setStatus('error')
        setError(e.error?.message ?? 'Unknown map error')
      }
    })

    // The camera can move every frame; refresh the on-screen coordinates only a few times a second.
    let viewTimer: number | undefined
    const publishView = () => {
      viewTimer = undefined
      if (disposed) return
      const center = map.getCenter()
      setView({ lng: center.lng, lat: center.lat, zoom: map.getZoom(), bearing: map.getBearing() })
    }

    map.on('move', () => {
      if (disposed) return

      const center = map.getCenter()

      // the starfield reads this ref directly, so it stays smooth
      viewRef.current.lng = center.lng
      viewRef.current.lat = center.lat
      viewRef.current.zoom = map.getZoom()

      viewTimer ??= window.setTimeout(publishView, 200)
    })

    // Any direct user interaction stops automatic rotation.
    const stop = () => setRotating(false)

    map.on('mousedown', stop)
    map.on('touchstart', stop)
    map.on('wheel', stop)

    // Idle globe rotation.
    const tick = (now: number) => {
      if (disposed) return

      raf = requestAnimationFrame(tick)
      if (now - last < SPIN_FRAME_MS) return
      const dt = Math.min((now - last) / 1000, 0.1) // no jump after a hidden tab
      last = now

      if (
        rotatingRef.current &&
        map.getZoom() < 4 &&
        !map.isMoving() &&
        !map.getLayer('atlas-hologram') && // a flight is selected
        !map.getLayer('atlas-train-hologram')
      ) {
        const center = map.getCenter()

        // tagged so that data loaders can tell the idle spin from the user moving the map
        map.jumpTo({ center: [center.lng + ROTATE_DEG_PER_SEC * dt, center.lat] }, { atlasRotate: true })
      }
    }

    raf = requestAnimationFrame(tick)

    return () => {
      disposed = true

      cancelAnimationFrame(raf)
      window.clearTimeout(viewTimer)

      setMapLoaded(false)
      map.remove()
      mapRef.current = null
    }
  }, [setRotating])

  // Layer switches, and the night side following the clock
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    map.setLayoutProperty(RELIEF_LAYER, 'visibility', relief ? 'visible' : 'none')
    map.setLayoutProperty(NIGHT_LAYER, 'visibility', dayNight ? 'visible' : 'none')
    if (!dayNight) return
    const refresh = () => {
      if (!document.hidden) map.getSource<maplibregl.ImageSource>(NIGHT_SOURCE)?.updateImage({ url: nightImage(Date.now()), coordinates: NIGHT_CORNERS })
    }
    refresh()
    const timer = window.setInterval(refresh, NIGHT_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [dayNight, relief, mapLoaded])

  // Only one kind of traffic is on the map at a time. Declared after the map effect, so on unmount
  // the map is already removed (both cleanups allow for that).
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapLoaded) return
    let remove: (() => void) | undefined
    let cancelled = false
    // each layer is its own download, so the globe appears before either has arrived
    const load =
      traffic === 'flights'
        ? import('../flights/flights').then((m) => m.addLiveFlights)
        : import('../trains/trains').then((m) => m.addTrains)
    load
      .then((add) => {
        if (cancelled) return
        if (traffic === 'trains') setRotating(false)
        remove = add(map)
      })
      .catch((err: unknown) => console.error('[ATLAS] Could not load the layer:', err))
    return () => {
      cancelled = true
      remove?.()
    }
  }, [traffic, mapLoaded, setRotating])

  const home = useCallback(() => {
    mapRef.current?.flyTo({
      center: GLOBE_DEFAULTS.center,
      zoom: GLOBE_DEFAULTS.zoom,
      bearing: 0,
      pitch: 0,
      duration: 1600,
    })
  }, [])

  return {
    containerRef,
    viewRef,
    status,
    error,
    view,
    rotating,
    setRotating,
    worldMode,
    setWorldMode,
    home,
    traffic,
    setTraffic,
    dayNight,
    setDayNight,
    relief,
    setRelief,
  }
}
