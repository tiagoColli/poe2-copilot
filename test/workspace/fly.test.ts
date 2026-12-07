import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const root = join(import.meta.dirname, '..', '..')

type Table = { name: string; values: Record<string, string> }

/** The tables of a flat Fly config, in order; enough for these checks. */
function tables(file: string): Table[] {
  const found: Table[] = [{ name: '', values: {} }]
  for (const raw of readFileSync(join(root, file), 'utf8').split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line)
    if (header?.[1] !== undefined) {
      found.push({ name: header[1], values: {} })
      continue
    }
    const pair = /^([\w.]+)\s*=\s*(.+)$/.exec(line)
    const table = found.at(-1)
    if (pair?.[1] !== undefined && pair[2] !== undefined && table) {
      table.values[pair[1]] = pair[2].replace(/^'(.*)'$/, '$1')
    }
  }
  return found
}

function table(file: string, name: string): Table[] {
  return tables(file).filter(found => found.name === name)
}

describe.each(['fly.toml', 'fly.server.toml'])('%s', file => {
  test('sets HOSTED to true', () => {
    expect(table(file, 'env').map(env => env.values.HOSTED)).toEqual(['true'])
  })
})

describe('fly.toml (worker)', () => {
  test('opens no port', () => {
    const names = tables('fly.toml').map(found => found.name)
    expect(names).not.toContain('services')
    expect(names).not.toContain('http_service')
  })
})

describe('fly.server.toml (server)', () => {
  test('the service forwards to the HTTP_PORT the server listens on', () => {
    const [env] = table('fly.server.toml', 'env')
    const services = table('fly.server.toml', 'services')
    expect(services).toHaveLength(1)
    expect(services[0]?.values.internal_port).toBe(env?.values.HTTP_PORT)
  })

  test('exposes only port 443, with TLS', () => {
    const ports = table('fly.server.toml', 'services.ports')
    expect(ports.map(port => port.values)).toEqual([
      { port: '443', handlers: "['tls', 'http']" },
    ])
  })
})
