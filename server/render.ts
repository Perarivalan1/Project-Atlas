
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'

import {
  createFlightsHandler,
  readConfig,
} from './flightsApi.ts'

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
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization',
  )
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

const server = createServer(async (req, res) => {
  setCors(req, res)

  const parsed = new URL(
    req.url ?? '/',
    `http://${req.headers.host ?? 'localhost'}`,
  )

  // Handle CORS preflight.
  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    return res.end()
  }

  // Health check.
  if (req.method === 'GET' && parsed.pathname === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      service: 'atlas-backend',
      timestamp: Date.now(),
    })
  }

  // Network diagnostic.
  if (
    req.method === 'GET' &&
    parsed.pathname === '/diagnostics/network'
  ) {
    const targets = [
      'https://example.com',
      'https://auth.opensky-network.org',
      'https://opensky-network.org/api/states/all',
    ]

    const results = await Promise.all(
      targets.map(async (url) => {
        try {
          const response = await fetch(url, {
            signal: AbortSignal.timeout(10000),
          })

          const httpStatus = response.status

          await response.body?.cancel()

          return {
            url,
            reachable: true,
            httpStatus,
          }
        } catch (error) {
          const err = error as Error

          return {
            url,
            reachable: false,
            error: err.name,
            message: err.message,
          }
        }
      }),
    )

    return sendJson(res, 200, { results })
  }

  // Flight API.
  if (!parsed.pathname.startsWith('/api/flights/')) {
    return sendJson(res, 404, {
      error: {
        kind: 'not_found',
        message: 'Unknown endpoint',
      },
    })
  }

  // Convert /api/flights/world into /world.
  const pathname =
    parsed.pathname.replace(/^\/api\/flights/, '') || '/'

  req.url = pathname + parsed.search

  try {
    return await flightsHandler(req, res, () => {
      sendJson(res, 404, {
        error: {
          kind: 'not_found',
          message: 'Unknown flights endpoint',
        },
        receivedPath: req.url,
      })
    })
  } catch (error) {
    console.error('[ATLAS] Flight handler error:', error)

    if (!res.headersSent) {
      sendJson(res, 500, {
        error: {
          kind: 'internal_error',
          message: 'Internal server error',
        },
      })
    }
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[ATLAS] Backend listening on ${HOST}:${PORT}`)
})
