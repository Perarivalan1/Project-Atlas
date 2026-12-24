
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createFlightsHandler, readConfig } from './flightsApi.ts'

const PORT = Number(process.env.PORT) || 10000
const HOST = '0.0.0.0'

const allowedOrigins = new Set(
  (process.env.ATLAS_FRONTEND_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)

const flightsHandler = createFlightsHandler(
  readConfig(process.env, process.cwd()),
)

function setCors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin?.replace(/\/+$/, '')

  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

const server = createServer((req, res) => {
  setCors(req, res)

  const parsed = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    return res.end()
  }

  if (req.method === 'GET' && parsed.pathname === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      service: 'atlas-backend',
      timestamp: Date.now(),
    })
  }

  // Temporary OpenSky connectivity diagnostic.
  if (req.method === 'GET' && parsed.pathname === '/diagnostics/opensky') {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)

    void fetch('https://auth.opensky-network.org/api/states/all', {
      method: 'GET',
      signal: controller.signal,
    })
      .then((response) => {
        sendJson(res, 200, {
          reachable: true,
          httpStatus: response.status,
          message: 'OpenSky authentication host is reachable.',
        })
      })
      .catch((error: unknown) => {
        const err = error as Error & { cause?: unknown }

        sendJson(res, 200, {
          reachable: false,
          error: err.name,
          message: err.message,
          cause: String(err.cause ?? 'No additional details'),
        })
      })
      .finally(() => clearTimeout(timeout))

    return
  }

  if (!parsed.pathname.startsWith('/api/flights/')) {
    return sendJson(res, 404, {
      error: {
        kind: 'not_found',
        message: 'Unknown endpoint',
      },
    })
  }

  const pathname = parsed.pathname.replace(/^\/api\/flights/, '') || '/'
  req.url = pathname + parsed.search

  return flightsHandler(req, res, () => {
    sendJson(res, 404, {
      error: {
        kind: 'not_found',
        message: 'Unknown flights endpoint',
      },
      receivedPath: req.url,
    })
  })
})

server.listen(PORT, HOST, () => {
  console.log(`[ATLAS] Backend listening on ${HOST}:${PORT}`)
})
