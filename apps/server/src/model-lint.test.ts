import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import { BANNED_AI_EXPORTS, BANNED_MODEL_MODULES } from '@poe2/model'

const root = findRepoRoot() ?? ''

const restricted = new Set(['no-restricted-imports', 'no-restricted-syntax'])

async function restrictedRules(
  filePath: string,
  text: string,
): Promise<string[]> {
  const eslint = new ESLint({ cwd: root })
  const [result] = await eslint.lintText(text, {
    filePath: join(root, filePath),
  })
  return (result?.messages ?? [])
    .map(message => message.ruleId ?? '')
    .filter(rule => restricted.has(rule))
    .sort()
}

const callProbe = `
import { streamText } from 'ai'
import { generateText, generateObject, streamObject, ToolLoopAgent } from 'ai'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'

export const probe = [streamText, generateText, generateObject, streamObject, ToolLoopAgent, createOpenRouter]
`

const namespaceProbe = `
import * as ai from 'ai'

export const probe = ai
`

const dynamicProbe = `
export async function probe() {
  return [await import('ai'), await import('@openrouter/ai-sdk-provider')]
}
`

const allowedProbe = `
import type { generateText } from 'ai'
import { tool, wrapLanguageModel, type LanguageModel } from 'ai'

export type Probe = [typeof generateText, LanguageModel, typeof tool, typeof wrapLanguageModel]
`

const testProbe = `
import { MockLanguageModelV4 } from 'ai/test'

export const probe = MockLanguageModelV4
`

const disabledProbe = `
// eslint-disable-next-line no-restricted-imports
import { streamText } from 'ai'
/* eslint-disable */
import { generateText } from 'ai'

export const probe = [streamText, generateText]
`

const SCOPES = [
  'apps/server/src/start.ts',
  'apps/server/src/start.test.ts',
  'packages/tools/src/kb-search.ts',
  'packages/jobs/src/define.ts',
  'packages/db/src/index.ts',
  'packages/core/src/config.ts',
]

describe('the model-call import guard', () => {
  test.each(SCOPES)(
    'a call of the SDK or an import of the provider fails in %s',
    async file => {
      expect(await restrictedRules(file, callProbe)).toEqual(
        Array<string>(6).fill('no-restricted-imports'),
      )
    },
    60_000,
  )

  test.each(SCOPES)(
    'a namespace import of ai and a dynamic import fail in %s',
    async file => {
      expect(await restrictedRules(file, namespaceProbe)).toEqual([
        'no-restricted-imports',
      ])
      expect(await restrictedRules(file, dynamicProbe)).toContain(
        'no-restricted-syntax',
      )
    },
    60_000,
  )

  test('the tools and jobs packages keep their older bans', async () => {
    const undici = `import { request } from 'undici'\nexport const probe = request\n`
    for (const file of [
      'packages/tools/src/kb-search.ts',
      'packages/jobs/src/define.ts',
    ]) {
      expect(await restrictedRules(file, undici)).toEqual([
        'no-restricted-imports',
      ])
    }
  }, 60_000)

  test('the model package may call the SDK', async () => {
    expect(
      await restrictedRules('packages/model/src/client.ts', callProbe),
    ).toEqual([])
    expect(
      await restrictedRules('packages/model/src/client.ts', dynamicProbe),
    ).toEqual([])
  }, 60_000)

  test('types from ai and the test model from ai/test are allowed in a test', async () => {
    for (const file of [
      'apps/server/src/start.test.ts',
      'packages/tools/src/kb-search.test.ts',
    ]) {
      expect(await restrictedRules(file, allowedProbe)).toEqual([])
      expect(await restrictedRules(file, testProbe)).toEqual([])
    }
  }, 60_000)

  test('an inline eslint-disable does not lift the rule', async () => {
    expect(
      await restrictedRules('apps/server/src/start.ts', disabledProbe),
    ).toEqual(['no-restricted-imports', 'no-restricted-imports'])
  }, 60_000)
})

function sourceFiles(): string[] {
  return globSync('{apps,packages,test}/**/*.ts', {
    cwd: root,
    exclude: path => /node_modules|[\\/]dist[\\/]/.test(path),
  })
    .map(file => file.replaceAll('\\', '/'))
    .filter(file => !file.startsWith('packages/model/src/'))
}

type Use = { file: string; what: string }

function modelUses(file: string, text: string): Use[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const uses: Use[] = []
  const literal = (node: ts.Node | undefined) =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const module = literal(node.moduleSpecifier)
      const clause = node.importClause
      if (module !== undefined && BANNED_MODEL_MODULES.includes(module)) {
        uses.push({ file, what: module })
      }
      if (
        module === 'ai' &&
        clause !== undefined &&
        clause.phaseModifier === undefined
      ) {
        const bindings = clause.namedBindings
        if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
          uses.push({ file, what: '* as ai' })
        } else if (bindings !== undefined) {
          for (const element of bindings.elements) {
            const name = (element.propertyName ?? element.name).text
            if (!element.isTypeOnly && BANNED_AI_EXPORTS.includes(name)) {
              uses.push({ file, what: name })
            }
          }
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const module = literal(node.arguments[0])
      if (module === 'ai' || BANNED_MODEL_MODULES.includes(module ?? '')) {
        uses.push({ file, what: `import('${module ?? ''}')` })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return uses
}

describe('the real tree', () => {
  test('no module outside @poe2/model calls the SDK or imports the provider', () => {
    const files = sourceFiles()
    expect(files.length).toBeGreaterThan(100)
    // The lazy load of the parts validator is the one allowed dynamic import of ai.
    const uses = files
      .filter(file => file !== 'packages/db/src/chat/parts.ts')
      .flatMap(file => modelUses(file, readFileSync(join(root, file), 'utf8')))
    expect(uses).toEqual([])
  })

  test('the scan finds each kind of banned use in a probe', () => {
    const probe = [
      "import { streamText } from 'ai'",
      "import * as ai from 'ai'",
      "import { createOpenRouter } from '@openrouter/ai-sdk-provider'",
      "export const lazy = () => import('ai')",
      "import type { generateText } from 'ai'",
      "import { type streamObject, tool } from 'ai'",
    ].join('\n')
    expect(modelUses('probe.ts', probe).map(use => use.what)).toEqual([
      'streamText',
      '* as ai',
      '@openrouter/ai-sdk-provider',
      "import('ai')",
    ])
  })
})

describe('the banned list', () => {
  const MODEL_CALLING = new RegExp(
    [
      '^generate',
      '^stream',
      '^embed',
      '^rerank$',
      '^transcribe$',
      '^experimental_(stream|generate|decide|extract|evaluate|start|transcribe)',
      'Agent',
    ].join('|'),
  )
  /** Match the pattern without calling a model. */
  const NOT_CALLING = new Set(['generateId', 'experimental_createSteering'])

  test('covers every model-calling export of the installed ai package', async () => {
    const require = createRequire(
      join(root, 'packages', 'model', 'package.json'),
    )
    const installed = (await import(
      pathToFileURL(require.resolve('ai')).href
    )) as Record<string, unknown>
    const calling = Object.keys(installed).filter(
      name => MODEL_CALLING.test(name) && !NOT_CALLING.has(name),
    )
    expect(calling.length).toBeGreaterThan(10)
    expect(calling.filter(name => !BANNED_AI_EXPORTS.includes(name))).toEqual(
      [],
    )
  })

  test('names no export the installed ai package lacks', async () => {
    const require = createRequire(
      join(root, 'packages', 'model', 'package.json'),
    )
    const installed = (await import(
      pathToFileURL(require.resolve('ai')).href
    )) as Record<string, unknown>
    expect(BANNED_AI_EXPORTS.filter(name => !(name in installed))).toEqual([])
  })
})
