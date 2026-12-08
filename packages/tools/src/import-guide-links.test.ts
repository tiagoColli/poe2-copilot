import { describe, expect, test } from 'vitest'
import { ToolError } from './define.ts'
import { importGuideLinksTool } from './import-guide-links.ts'
import { registry } from './index.ts'
import { testToolContext } from './test-context.ts'

const link = {
  url: 'https://guides.example.com/poe2/a',
  title: 'Guide A',
  guideType: 'build',
}

function issuesOf(result: Awaited<ReturnType<typeof call>>) {
  if (result.kind !== 'invalid_input') {
    throw new Error(`expected invalid_input, got ${result.kind}`)
  }
  return result.issues
}

function call(input: unknown) {
  return registry.call('import_guide_links', input, testToolContext())
}

describe('import_guide_links', () => {
  test('T2 a link with summary is refused, not stripped', async () => {
    const issues = issuesOf(
      await call({ links: [{ ...link, summary: 'copied' }] }),
    )
    expect(issues.map(issue => issue.path)).toEqual([['links', 0]])
    expect(issues[0]?.message).toContain('"summary"')
  })

  test('T3 a status beside the links is refused at the root', async () => {
    const issues = issuesOf(await call({ links: [link], status: 'reviewed' }))
    expect(issues.map(issue => issue.path)).toEqual([[]])
    expect(issues[0]?.message).toContain('"status"')
  })

  test('T4 without a database the tool says it needs one', async () => {
    await expect(call({ links: [link] })).rejects.toThrow(ToolError)
    await expect(call({ links: [link] })).rejects.toThrow(
      'This tool needs the database',
    )
  })

  test('T5 a duplicate URL is invalid input naming both indexes', async () => {
    const result = await call({
      links: [link, { ...link, url: `${link.url}/` }],
    })
    expect(result).toEqual({
      kind: 'invalid_input',
      issues: [
        {
          path: ['links', 1],
          message: 'links[1] is the same link as links[0]',
        },
      ],
    })
  })

  test('T7 the description says only what the user typed or confirmed, never fetch the site, stored as not reviewed', () => {
    const { description } = importGuideLinksTool
    expect(description).toContain('only what the user typed or confirmed')
    expect(description).toContain("never open or fetch the guide's site")
    expect(description).toContain('stored as not reviewed')
    expect(description).toContain('never guide text')
    expect(description).toContain(
      'Links already reviewed are left as they are and counted skipped',
    )
  })

  test('T10 51 links are refused: a chat sends at most 50', async () => {
    const links = Array.from({ length: 51 }, (_, i) => ({
      ...link,
      url: `${link.url}/${String(i)}`,
    }))
    const issues = issuesOf(await call({ links }))
    expect(issues.map(issue => issue.path)).toEqual([['links']])
  })

  test('T8 the JSON schema builds: a links array of 1 to 50 strict links', () => {
    const schema = registry.get('import_guide_links')?.jsonSchema as {
      additionalProperties: boolean
      required: string[]
      properties: {
        links: {
          minItems: number
          maxItems: number
          items: { additionalProperties: boolean; required: string[] }
        }
      }
    }
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual(['links'])
    expect(schema.properties.links).toMatchObject({
      minItems: 1,
      maxItems: 50,
      items: { additionalProperties: false },
    })
    expect(schema.properties.links.items.required).toEqual([
      'url',
      'title',
      'guideType',
    ])
  })
})
