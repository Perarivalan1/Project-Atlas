
import { createServer } from 'node:http'
import { createFlightsHandler, readConfig } from './flightsApi.ts'
import { createCamsHandler } from './camsApi.ts'
import { createTrainsHandler } from './trainsApi.ts'

const config = readConfig(process.env, process.cwd())
const flightsHandler = createFlightsHandler(config)
const trainsHandler = createTrainsHandler(process.env)
const camsHandler = createCamsHandler(process.env)

const PORT = Number(process.env.PORT) || 10000

const server = createServer((req, res) => {
  const originalUrl = req.url ?? '/'
  const pathname = new URL(originalUrl, 'http://localhost').pathname

  if (pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok', service: 'ATLAS flights API' }))
    return
  }

  if (pathname === '/api/cams') {
    void camsHandler(req, res)
    return
  }

  if (pathname.startsWith('/api/trains/')) {
    req.url = originalUrl.slice('/api/trains'.length)
    void trainsHandler(req, res)
    return
  }

  if (
    pathname !== '/api/flights' &&
    !pathname.startsWith('/api/flights/')
  ) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'Not found' }))
    return
  }

  // Vite normally strips this prefix when mounting its middleware.
  // Reproduce that behavior for the standalone Node server.
  req.url = originalUrl.slice('/api/flights'.length) || '/'

  void flightsHandler(req, res, (error) => {
    if (error) console.error('[ATLAS] Flight API error:', error)
    // next() without an error means the request was not handled (not a GET): answer instead of hanging
    if (!res.headersSent) res.writeHead(error ? 500 : 405)
    if (!res.writableEnded) res.end(error ? 'Internal server error' : 'Method not allowed')
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[ATLAS] Flight API listening on port ${PORT}`)
})
