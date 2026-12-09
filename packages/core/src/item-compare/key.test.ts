import { describe, expect, test } from 'vitest'
import { modKey } from './key.ts'
import { fixtureItem } from './test-items.ts'

describe('modKey', () => {
  test.each([
    ['+#% to Cold Resistance', '#% to Cold Resistance'],
    ['-#% to Cold Resistance', '#% to Cold Resistance'],
    ['+# to maximum Life', '# to maximum Life'],
    ['-# to maximum Life', '# to maximum Life'],
    ['# to maximum Life', '# to maximum Life'],
    [
      "Has +# to +# Physical damage, +# to +# per Boss's Face Broken",
      "Has # to # Physical damage, # to # per Boss's Face Broken",
    ],
    ['#-#', '#-#'],
    ['Adds # to # Cold Damage', 'Adds # to # Cold Damage'],
    ['Knocks Back Enemies on Hit', 'Knocks Back Enemies on Hit'],
  ])('%s becomes %s', (template, key) => {
    expect(modKey(template)).toBe(key)
  })

  test('reduced and increased stay two keys', () => {
    expect(modKey('#% reduced Attack Speed')).not.toBe(
      modKey('#% increased Attack Speed'),
    )
  })
})

describe('test-items', () => {
  test('fixtureItem reads a fixture by name and refuses an unknown name', () => {
    expect(fixtureItem('0.5.5/rare-ring-crafted.advanced').rarity).toBe('rare')
    expect(() => fixtureItem('0.5.5/nothing.advanced')).toThrow(
      'unknown fixture',
    )
  })
})
