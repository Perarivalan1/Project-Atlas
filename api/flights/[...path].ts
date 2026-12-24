
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createFlightsHandler, readConfig } from '../../server/flightsApi.ts'

type VercelRequest = IncomingMessage & {
  query?: Record<string, string | string[]>
}

const flightsHandler = createFlightsHandler(
  readConfig(process.env, process.cwd()),
)

export default function handler(
  req: VercelRequest,
  res: ServerResponse,
) {
  const parsed = new URL(req.url ?? '/', 'http://localhost')

  // Vercel catch-all route parameter, e.g. ["world"] or ["track", "abc123"].
  const route = req.query?.path
  const segments = Array.isArray(route)
    ? route
    : typeof route === 'string'
      ? [route]
      : []

  let pathname: string

  if (segments.length > 0) {
    // Prefer Vercel's actual catch-all route parameter.
    pathname = '/' + segments.join('/')
  } else {
    // Fallback to the incoming request URL.
    pathname = parsed.pathname.replace(
      /^\/api\/flights(?=\/|$)/,
      '',
    )
  }

  // Normalize the path.
  pathname = pathname.replace(/\/+$/, '') || '/'

  // Pass the normalized path to the existing service.
  req.url = pathname + parsed.search

  console.log('[ATLAS API]', {
    method: req.method,
    originalUrl: parsed.pathname,
    route: segments,
    normalizedUrl: req.url,
  })

  return flightsHandler(req, res, () => {
    res.statusCode = 404
    res.setHeader('content-type', 'application/json')

    res.end(JSON.stringify({
      error: {
        kind: 'not_found',
        message: 'Unknown flights endpoint',
      },
      receivedPath: req.url,
    }))
  })
}
