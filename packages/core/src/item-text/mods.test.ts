import { describe, expect, test } from 'vitest'
import {
  groupMods,
  HEADER_WITHOUT_LINES,
  NO_HEADER,
  NO_MOD_FOR_REMINDER,
  UNKNOWN_HEADER,
  type GroupedMods,
} from './mods.ts'
import type { Section } from './sections.ts'

function sectionsOf(...sections: string[][]): Section[] {
  let line = 0
  return sections.map((texts, index) => ({
    index,
    lines: texts.map(text => ({ line: line++, text })),
  }))
}

function advanced(...lines: string[]): GroupedMods {
  return groupMods(sectionsOf(lines), true)
}

function plain(...lines: string[]): GroupedMods {
  return groupMods(sectionsOf(lines), false)
}

function sources(grouped: GroupedMods): string[] {
  return grouped.mods.map(entry => entry.mod.source)
}

describe('groupMods', () => {
  test('M1–M8: source from the line suffix, else the header, else explicit', () => {
    expect(
      sources(
        advanced('{ Implicit Modifier }', '+23(20-30)% to Cold Resistance'),
      ),
    ).toEqual(['implicit'])
    expect(
      sources(
        advanced(
          '{ Fractured Suffix Modifier "of the Ice" (Tier: 2) — Elemental, Cold, Resistance }',
          '+37(36-40)% to Cold Resistance',
        ),
      ),
    ).toEqual(['fractured'])
    expect(
      sources(
        advanced(
          '{ Prefix Modifier "Flaring" (Tier: 1) — Damage, Physical, Attack }',
          'Adds 54(37-55) to 94(63-94) Physical Damage (desecrated)',
        ),
      ),
    ).toEqual(['desecrated'])
    expect(sources(plain('+23% to Cold Resistance (implicit)'))).toEqual([
      'implicit',
    ])
    expect(sources(plain('+23% to Cold Resistance'))).toEqual(['explicit'])
    expect(
      sources(
        advanced(
          '{ Unique Modifier — Mana }',
          '40% increased Mana Regeneration Rate',
        ),
      ),
    ).toEqual(['explicit'])
    expect(sources(plain('+12% increased Armour (added rune)'))).toEqual([
      'rune',
    ])
  })

  test('M7: an enchant line in advanced text is its own mod', () => {
    const grouped = advanced('Allocates Cooked (enchant)')
    expect(grouped.rejected).toEqual([])
    expect(grouped.mods.map(entry => entry.mod)).toEqual([
      {
        source: 'enchant',
        text: 'Allocates Cooked (enchant)',
        template: 'Allocates Cooked',
        values: [],
        lines: [
          {
            text: 'Allocates Cooked (enchant)',
            template: 'Allocates Cooked',
            values: [],
            suffix: 'enchant',
          },
        ],
        reminderText: [],
      },
    ])
  })

  test('M8: a rune line right after a header is its own mod', () => {
    const grouped = advanced(
      '{ Prefix Modifier "Merciless" (Tier: 1) — Damage, Physical, Attack }',
      '173(170-179)% increased Physical Damage',
      '36% increased Physical Damage (rune)',
    )
    expect(
      grouped.mods.map(entry => [entry.mod.source, entry.mod.lines.length]),
    ).toEqual([
      ['explicit', 1],
      ['rune', 1],
    ])
    expect(grouped.mods[1]?.mod.header).toBeUndefined()
  })

  test('M8b: a suffix on the line beats the header', () => {
    const [entry] = advanced(
      '{ Suffix Modifier "of Infamy" — Attack, Speed }',
      '25(23-25)% increased Attack Speed (fractured)',
    ).mods
    expect(entry?.mod).toMatchObject({ source: 'fractured', type: 'suffix' })
  })

  test('M9: two lines under one header are one mod with type, name, tier and tags', () => {
    const grouped = advanced(
      '{ Suffix Modifier "of Destruction" (Tier: 1) }',
      'Monsters have 293(260-300)% increased Critical Hit Chance',
      '+26(26-30)% to Monster Critical Damage Bonus',
    )
    expect(grouped.mods).toHaveLength(1)
    const [entry] = grouped.mods
    expect(entry?.headerLine).toBe(0)
    expect(entry?.lineNumbers).toEqual([1, 2])
    expect(entry?.mod).toMatchObject({
      source: 'explicit',
      type: 'suffix',
      header: { name: 'of Destruction', tier: 1, tags: [] },
      text: 'Monsters have 293(260-300)% increased Critical Hit Chance\n+26(26-30)% to Monster Critical Damage Bonus',
      template:
        'Monsters have #% increased Critical Hit Chance\n+#% to Monster Critical Damage Bonus',
      values: [
        { value: 293, range: { from: 260, to: 300 } },
        { value: 26, range: { from: 26, to: 30 } },
      ],
    })
  })

  test('M10: the same text from two sources gives two mods', () => {
    const grouped = groupMods(
      sectionsOf(
        ['36% increased Physical Damage (rune)'],
        [
          '{ Prefix Modifier "Heavy" (Tier: 5) — Damage, Physical, Attack }',
          '36% increased Physical Damage',
        ],
      ),
      true,
    )
    expect(sources(grouped)).toEqual(['rune', 'explicit'])
  })

  test('M11: a line in parentheses is reminder text of the mod before it', () => {
    const [entry] = advanced(
      '{ Suffix Modifier "of Bursting" (Tier: 1) — Attack }',
      'Loads 2 additional bolts',
      '(Bolts are loaded one at a time)',
    ).mods
    expect(entry?.mod.reminderText).toEqual([
      '(Bolts are loaded one at a time)',
    ])
    expect(entry?.reminderLines).toEqual([2])
    expect(entry?.mod.lines).toHaveLength(1)
  })

  test('M12: a line before the first header in advanced text is unparsed', () => {
    const grouped = advanced(
      'Something new',
      '{ Implicit Modifier }',
      'Loads an additional bolt',
    )
    expect(grouped.rejected).toEqual([
      {
        line: { line: 0, text: 'Something new' },
        section: 0,
        reason: NO_HEADER,
      },
    ])
    expect(grouped.mods).toHaveLength(1)
  })

  test('M12b: an enchant line before the first header is its own mod', () => {
    const grouped = advanced(
      'Allocates Cooked (enchant)',
      '{ Implicit Modifier }',
      '18(12-20)% increased Rarity of Items found',
    )
    expect(grouped.rejected).toEqual([])
    expect(sources(grouped)).toEqual(['enchant', 'implicit'])
  })

  test('M13: plain text gives one mod per line, with no header, tier, name, tags or range', () => {
    const grouped = plain(
      'Adds 5 to 82 Lightning Damage',
      '+57 to Accuracy Rating',
      '15% increased Light Radius',
    )
    expect(grouped.mods).toHaveLength(3)
    for (const { mod } of grouped.mods) {
      expect(mod.header).toBeUndefined()
      expect(mod.type).toBeUndefined()
      expect(mod.values.every(value => value.range === undefined)).toBe(true)
    }
  })

  test('M14: a Veiled header over a Desecrated Prefix or Suffix line is an unrevealed desecrated mod', () => {
    const grouped = advanced(
      '{ Prefix Modifier "Veiled" }',
      'Desecrated Prefix',
      '{ Suffix Modifier "Veiled" }',
      'Desecrated Suffix',
      '{ Suffix Modifier "of the Fox" (Tier: 3) — Attribute }',
      '+20(18-22) to Dexterity',
    )
    expect(grouped.rejected).toEqual([])
    expect(
      grouped.mods.map(({ mod }) => [mod.source, mod.type, mod.unrevealed]),
    ).toEqual([
      ['desecrated', 'prefix', true],
      ['desecrated', 'suffix', true],
      ['explicit', 'suffix', undefined],
    ])
    expect(grouped.mods[0]?.mod.text).toBe('Desecrated Prefix')
    expect(grouped.mods[0]?.mod.header?.name).toBe('Veiled')

    const named = advanced(
      '{ Prefix Modifier "Veiled" (Tier: 2) — Life }',
      '+50(40-59) to maximum Life',
    )
    expect(named.mods[0]?.mod.source).toBe('explicit')
    expect(named.mods[0]?.mod.unrevealed).toBeUndefined()
  })

  test('an unknown header is unparsed and the lines after it too', () => {
    const grouped = advanced('{ Weird Thing }', '+1 to Strength')
    expect(grouped.rejected.map(r => r.reason)).toEqual([
      UNKNOWN_HEADER,
      NO_HEADER,
    ])
    expect(grouped.mods).toEqual([])
  })

  test('M15: an enchant header makes its lines one enchant mod', () => {
    const grouped = advanced(
      '{ Corruption Enhancement — Life }',
      '+38(30-40) to maximum Life',
    )
    expect(sources(grouped)).toEqual(['enchant'])
    expect(grouped.mods[0]?.mod.values).toEqual([
      { value: 38, range: { from: 30, to: 40 } },
    ])
    expect(grouped.mods[0]?.mod).not.toHaveProperty('type')
    expect(grouped.rejected).toEqual([])
  })

  test('M16: an anoint under { Enhancement } is one enchant mod', () => {
    const grouped = advanced(
      '{ Enhancement }',
      'Allocates Efficient Inscriptions — Unscalable Value',
    )
    expect(sources(grouped)).toEqual(['enchant'])
    expect(grouped.mods[0]?.mod.lines[0]?.unscalable).toBe(true)
  })

  test('M17: a fractured crafted suffix is a fractured suffix', () => {
    const grouped = advanced(
      '{ Fractured Crafted Suffix Modifier "of Archaeology" (Tier: 1) }',
      '15(15-18)% increased Rarity of Items found',
    )
    expect(sources(grouped)).toEqual(['fractured'])
    expect(grouped.mods[0]?.mod.type).toBe('suffix')
  })

  test('M17: a header with no lines under it is unparsed, not an empty mod', () => {
    const last = advanced(
      '+1 to Strength',
      '{ Prefix Modifier "Hale" (Tier: 1) }',
    )
    expect(last.mods).toEqual([])
    expect(last.rejected.map(r => [r.line.line, r.reason])).toEqual([
      [0, NO_HEADER],
      [1, HEADER_WITHOUT_LINES],
    ])

    const twoHeaders = advanced(
      '{ Prefix Modifier "Hale" (Tier: 1) }',
      '{ Suffix Modifier "of Ice" (Tier: 2) }',
      '+20(15-25)% to Cold Resistance',
    )
    expect(twoHeaders.mods.map(entry => entry.mod.text)).toEqual([
      '+20(15-25)% to Cold Resistance',
    ])
    expect(twoHeaders.rejected.map(r => [r.line.line, r.reason])).toEqual([
      [0, HEADER_WITHOUT_LINES],
    ])

    const enchantLine = advanced(
      '{ Enhancement }',
      'Allocates Efficient Inscriptions (enchant)',
    )
    expect(enchantLine.mods.map(entry => entry.mod.text)).toEqual([
      'Allocates Efficient Inscriptions (enchant)',
    ])
    expect(enchantLine.rejected.map(r => [r.line.line, r.reason])).toEqual([
      [0, HEADER_WITHOUT_LINES],
    ])

    const reminderOnly = advanced(
      '{ Prefix Modifier "Hale" (Tier: 1) }',
      '(Bolts are reloaded automatically)',
    )
    expect(reminderOnly.mods).toEqual([])
    expect(reminderOnly.rejected.map(r => [r.line.line, r.reason])).toEqual([
      [0, HEADER_WITHOUT_LINES],
      [1, NO_MOD_FOR_REMINDER],
    ])
  })
})
