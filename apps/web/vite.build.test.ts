// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

let outDir: string
let html: string
let assets: Map<string, string>

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'poe2-web-build-'))
  await build({
    root: import.meta.dirname,
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true },
  })
  html = readFileSync(join(outDir, 'index.html'), 'utf8')
  assets = new Map(
    readdirSync(join(outDir, 'assets')).map(name => [
      name,
      readFileSync(join(outDir, 'assets', name), 'utf8'),
    ]),
  )
}, 60_000)

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true })
})

describe('the built page', () => {
  test('builds a page that fits the policy', () => {
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/)
    expect(html).not.toMatch(/<style/)
    expect(html).not.toMatch(/\sstyle=/)
    expect(html).not.toMatch(/\son[a-z]+=/i)
  })

  test('loads every script and stylesheet from /assets/', () => {
    const references = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)].map(
      match => match[1] ?? '',
    )
    expect(references.length).toBeGreaterThan(0)
    for (const reference of references) {
      expect(reference).toMatch(/^\/assets\//)
    }
  })

  test('has no data: URL in the built stylesheets', () => {
    const styles = [...assets].filter(([name]) => name.endsWith('.css'))
    expect(styles.length).toBeGreaterThan(0)
    for (const [name, text] of styles) {
      expect(text, name).not.toMatch(/url\(\s*["']?data:/)
    }
  })
})

describe('the built stylesheet', () => {
  test('holds the classes Streamdown uses', () => {
    const css = [...assets]
      .filter(([name]) => name.endsWith('.css'))
      .map(([, text]) => text)
      .join('\n')
    expect(css).toContain(['wrap', 'anywhere'].join('-'))
  })
})

describe('the built scripts', () => {
  test('hold no server code', () => {
    const scripts = [...assets].filter(([name]) => name.endsWith('.js'))
    expect(scripts.length).toBeGreaterThan(0)
    for (const [name, text] of scripts) {
      expect(text, name).not.toMatch(/@poe2\/db|pg-pool|postgres/)
    }
  })
})
