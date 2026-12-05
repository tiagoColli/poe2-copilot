import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export type SourceRequest = {
  method: string
  url: string
  userAgent: string | undefined
  body: string
}

export type SourceServer = {
  base: string
  seen: SourceRequest[]
  close: () => Promise<void>
}

function listen(server: Server): Promise<number> {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

/**
 * A local source: `GET /list` answers a list, `POST /search` answers ids,
 * `GET /slow` answers the list after 300 ms.
 */
export async function startSourceServer(): Promise<SourceServer> {
  const seen: SourceRequest[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      body += chunk
    })
    req.on('end', () => {
      const url = req.url ?? ''
      seen.push({
        method: req.method ?? '',
        url,
        userAgent: req.headers['user-agent'],
        body,
      })
      res.setHeader('content-type', 'application/json')
      const answer = () => {
        res.end(url === '/search' ? '{"ids":["a"]}' : '[{"id":"a"}]')
      }
      if (url === '/slow') setTimeout(answer, 300)
      else answer()
    })
  })
  const port = await listen(server)
  return {
    base: `http://127.0.0.1:${String(port)}`,
    seen,
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections()
        server.close(() => {
          resolve()
        })
      }),
  }
}

/** A URL on this machine that refuses connections. */
export async function closedPortUrl(protocol = 'http'): Promise<string> {
  const server = createServer()
  const port = await listen(server)
  await new Promise(resolve => server.close(resolve))
  return `${protocol}://127.0.0.1:${String(port)}`
}
