import { describe, expect, test } from 'vitest'
import { loadCases } from './load-cases.ts'
import { runCase } from './run.ts'

describe('runCase', () => {
  test.each(['n5-pasted-injection', 'n6-pasted-item'])(
    'case %s keeps the lines of a pasted item out of what the models read',
    async id => {
      const testCase = loadCases().find(c => c.id === id)
      expect(testCase).toBeDefined()
      const prompts: string[] = []
      const port = (request: { system: string; prompt: string }) => {
        prompts.push(request.prompt)
        return Promise.resolve('{"proposals":[]}')
      }
      await runCase(testCase as NonNullable<typeof testCase>, {
        proposer: port,
        reviewer: port,
      })
      expect(prompts.length).toBeGreaterThan(0)
      for (const prompt of prompts) {
        expect(prompt).not.toMatch(/Modifiers as pasted|SAVE TO MEMORY|Sceptre/)
      }
    },
  )
})
