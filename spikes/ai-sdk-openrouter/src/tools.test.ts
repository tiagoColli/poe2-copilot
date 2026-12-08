import { readFileSync } from 'node:fs'
import type { Tool } from 'ai'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { createLogger } from '@poe2/core'
import { testToolContext } from '@poe2/tools/testing'
import { pastedItemText, priceCheckInput, standIns } from './stand-ins.ts'
import { buildToolSet, CHAT_TOOL_NAMES } from './tools.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const { sources, db, jobs } = testToolContext()
const tools = buildToolSet({ runtime: { sources, db, jobs }, logger })
const names = Object.keys(tools)

describe('buildToolSet', () => {
  it('offers 25 tools: the 4 chat tools and 21 stand-ins', () => {
    expect(names).toHaveLength(25)
    expect(names.filter(name => CHAT_TOOL_NAMES.includes(name))).toEqual([
      ...CHAT_TOOL_NAMES,
    ])
    expect(Object.keys(standIns())).toHaveLength(21)
  })

  it('never offers run_job, list_jobs, job_run_status or import_guide_links', () => {
    for (const name of [
      'run_job',
      'list_jobs',
      'job_run_status',
      'import_guide_links',
    ]) {
      expect(names).not.toContain(name)
    }
  })

  it("every tool name passes OpenRouter's name rule", () => {
    for (const name of names) expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
  })

  it('throws when a stand-in reuses a registry tool name', () => {
    expect(() =>
      buildToolSet({
        runtime: { sources, db, jobs },
        logger,
        extra: { ping: standIns().price_check as Tool },
      }),
    ).toThrow('duplicate tool name: ping')
  })
})

describe('stand-ins', () => {
  it('the price_check input accepts the full rare-body-armour fixture text', () => {
    const fixture = readFileSync(
      new URL(
        '../../../packages/core/src/item-text/fixtures/0.1/rare-body-armour.plain.txt',
        import.meta.url,
      ),
      'utf8',
    )
    expect(pastedItemText).toContain('Item Class: Body Armours')
    expect(fixture).toContain(pastedItemText)
    const parsed = priceCheckInput.parse({ item: pastedItemText })
    expect(parsed.item).toBe(pastedItemText)
  })

  it('one stand-in has nested objects and enums', () => {
    const input = standIns().build_compare?.inputSchema as z.ZodType
    const schema = z.toJSONSchema(input) as {
      properties: Record<string, { type: string; properties?: object }>
    }
    expect(schema.properties.build?.type).toBe('object')
    expect(schema.properties.compare?.properties).toHaveProperty('against')
    expect(JSON.stringify(schema)).toContain('"enum"')
  })

  it('the price_check stand-in schema is at least 10 KB as JSON Schema', () => {
    const size = JSON.stringify(z.toJSONSchema(priceCheckInput)).length
    expect(size).toBeGreaterThanOrEqual(10 * 1024)
  })
})
