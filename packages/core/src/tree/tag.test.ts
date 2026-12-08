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

  test.each([
    [['1.0.0', '1.0.0-beta'], '1.0.0-beta'],
    [['1.0.0', '1.0.0 Hotfix 9', '1.0.0 Hotfix 10'], '1.0.0 Hotfix 9'],
    [['1.0.0', 'release 1.0.1'], 'release 1.0.1'],
  ])(
    'skips %j names with text beside the version instead of ranking them by name',
    (names, skippedName) => {
      const result = pickTreeTag(names)
      expect(result).toMatchObject({ ok: true, tag: '1.0.0', version: '1.0.0' })
      expect(result.ok && result.skipped.map(skip => skip.name)).toEqual(
        names.filter(name => name !== '1.0.0'),
      )
      expect(result.ok && result.skipped[0]).toEqual({
        name: skippedName,
        reason: 'not a plain version tag',
      })
    },
  )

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
