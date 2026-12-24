
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createFlightsHandler, readConfig } from './flightsApi.ts'

const PORT = Number(process.env.PORT) || 10000
const HOST = '0.0.0.0'

// Set this in Render to your Vercel frontend URL.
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

  if (!parsed.pathname.startsWith('/api/flights/')) {
    return sendJson(res, 404, {
      error: {
        kind: 'not_found',
        message: 'Unknown endpoint',
      },
    })
  }

  // Convert /api/flights/world into /world for the existing handler.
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
