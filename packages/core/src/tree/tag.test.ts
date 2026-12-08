import { describe, expect, test } from 'vitest'
import { pickTreeTag } from './tag.ts'

describe('pickTreeTag', () => {
  test.each([
    [['0.5.2', '0.5.1', '0.5.0', '0.4.0'], '0.5.2', '0.5.2'],
    [['0.4.0', '0.5.2', '0.5.0'], '0.5.2', '0.5.2'],
    [['0.5.2', '1.0'], '1.0', '1.0.0'],
    [['1.0.0', '1.0.0b', '1.0.0.1'], '1.0.0.1', '1.0.0'],
    [['1.0.0', '1.0.0b'], '1.0.0b', '1.0.0'],
    [['1.0.0', 'v1.0', '1.0'], 'v1.0', '1.0.0'],
  ])('picks the newest release tag of %j', (names, tag, version) => {
    expect(pickTreeTag(names)).toEqual({ ok: true, tag, version, skipped: [] })
  })

  test('skips names with no version and maintenance labels, and says why', () => {
    expect(pickTreeTag(['0.5.2', 'latest', '0.5.3 Restart'])).toEqual({
      ok: true,
      tag: '0.5.2',
      version: '0.5.2',
      skipped: [
        {
          name: 'latest',
          reason: 'game version label "latest": no version number',
        },
        { name: '0.5.3 Restart', reason: 'maintenance label' },
      ],
    })
  })

  test('refuses an empty list', () => {
    expect(pickTreeTag([])).toEqual({ ok: false, reason: 'no tags' })
  })

  test('refuses a list with no version tag and names them all', () => {
    expect(pickTreeTag(['latest', 'beta'])).toEqual({
      ok: false,
      reason: 'no version tag among: latest, beta',
    })
  })
})
