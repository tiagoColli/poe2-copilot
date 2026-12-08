import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { DENIED_HOSTS } from './forbidden-url.ts'

const posix = (path: string) => path.split(sep).join('/')

const root = fileURLToPath(new URL('../../../../', import.meta.url))

function sourceFiles(): string[] {
  const files: string[] = []
  for (const group of ['packages', 'apps']) {
    for (const entry of readdirSync(join(root, group), {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) continue
      const src = join(root, group, entry.name, 'src')
      let names: string[]
      try {
        names = readdirSync(src, { recursive: true, encoding: 'utf8' })
      } catch {
        continue
      }
      for (const name of names) {
        if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
          files.push(join(src, name))
        }
      }
    }
  }
  return files
}

describe('denied hosts', () => {
  test('the denied host names are written only in forbidden-url.ts', () => {
    const files = sourceFiles()
    expect(files.length).toBeGreaterThan(50)
    const found = files.filter(file => {
      const text = readFileSync(file, 'utf8')
      return DENIED_HOSTS.some(host => text.includes(host))
    })
    expect(found.map(file => posix(relative(root, file)))).toEqual([
      'packages/core/src/http/forbidden-url.ts',
    ])
  })
})
