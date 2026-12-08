import { describe, expect, test } from 'vitest'
import { parseGameVersion } from '../game-version.ts'
import { treeLag, treeLagMessage } from './lag.ts'

describe('treeLag', () => {
  test.each([
    ['0.5.2', ['0.4.0', '0.5.2', '0.5.5'], '0.5.5', true],
    ['1.0.0', ['0.5.5', '1.0.0'], '1.0.0', false],
    ['1.0.0', ['1.0.0', '1.0.1'], '1.0.1', true],
    ['0.10.0', ['0.9.0', '0.10.0', '0.2.0'], '0.10.0', false],
    ['0.5.2', [], null, false],
  ])('%s against %j', (version, known, newestKnown, behind) => {
    expect(treeLag(version, known)).toEqual({ newestKnown, behind })
  })

  test('behind when a newer version is known, using the parsed tag', () => {
    const { version } = parseGameVersion('1.0.0b')
    expect(treeLag(version, ['1.0.0'])).toEqual({
      newestKnown: '1.0.0',
      behind: false,
    })
  })
})

describe('treeLagMessage', () => {
  test('names the tag and the newest known version', () => {
    expect(treeLagMessage('0.5.2', '0.5.5')).toBe(
      'tree data is from 0.5.2; newest known 0.5.5',
    )
  })
})
