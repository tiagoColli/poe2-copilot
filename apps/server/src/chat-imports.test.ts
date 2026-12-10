import { globSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, test } from 'vitest'

const dir = import.meta.dirname

const files = globSync('**/*.ts', { cwd: dir })
  .map(file => file.split(sep).join('/'))
  .filter(
    file =>
      !/\.(int\.)?test\.ts$/.test(file) && !/(^|\/)test-[^/]*\.ts$/.test(file),
  )

const inChatCode = (file: string) =>
  file.startsWith('chat/') || file.startsWith('login/')

/** Static imports only: a dynamic `import()` is how start.ts loads the chat. */
function staticImports(text: string): string[] {
  return [
    ...text.matchAll(/^(?:import|export)\s[^;]*?\sfrom\s+'([^']+)'/gm),
  ].flatMap(match => match[1] ?? [])
}

describe('the heavy chat dependencies load only in chat mode', () => {
  test('better-auth and ai are imported statically only from login/ and chat/', () => {
    const offenders = files.filter(file => {
      if (inChatCode(file)) return false
      return staticImports(readFileSync(join(dir, file), 'utf8')).some(
        specifier =>
          specifier === 'ai' ||
          specifier.startsWith('ai/') ||
          specifier.startsWith('better-auth'),
      )
    })
    expect(offenders).toEqual([])
  })

  test('nothing outside login/ and chat/ imports chat/app.ts or login/ statically', () => {
    const offenders = files.filter(file => {
      if (inChatCode(file)) return false
      return staticImports(readFileSync(join(dir, file), 'utf8')).some(
        specifier =>
          /(^|\/)chat\/app\.ts$/.test(specifier) ||
          /(^|\/)login\//.test(specifier),
      )
    })
    expect(offenders).toEqual([])
  })

  test('start.ts loads the chat app and Better Auth with import()', () => {
    const text = readFileSync(join(dir, 'start.ts'), 'utf8')
    expect(text).toContain("import('./chat/app.ts')")
    expect(text).toContain("import('./login/auth.ts')")
  })
})
