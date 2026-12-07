import { describe, expect, test, vi } from 'vitest'
import { parseTrade2ImportArgs, runTrade2Import } from './trade2-import.ts'

describe('trade2:import arguments', () => {
  test('A1: no arguments run the job without a game version', () => {
    expect(parseTrade2ImportArgs([])).toEqual({ ok: true })
  })

  test('A2: --game-version gives the version', () => {
    expect(parseTrade2ImportArgs(['--game-version', '0.5.5'])).toEqual({
      ok: true,
      gameVersion: '0.5.5',
    })
  })

  test.each([
    ['A3: an empty version', ['--game-version=']],
    ['A4: an unknown flag', ['--force']],
    ['A5: a positional argument', ['0.5.5']],
  ])('%s is refused with the usage and no runtime', async (_name, argv) => {
    expect(parseTrade2ImportArgs(argv).ok).toBe(false)
    const createRuntime = vi.fn()
    const errors: string[] = []
    const code = await runTrade2Import({
      env: {},
      argv,
      stderr: text => errors.push(text),
      createRuntime,
    })
    expect(code).toBe(1)
    expect(errors.join('\n')).toContain('Usage: pnpm trade2:import')
    expect(createRuntime).not.toHaveBeenCalled()
  })
})
