import type { DocInput } from '@poe2/db'

export const versions = [
  { label: '0.5.0', releasedAt: new Date('2026-01-10T00:00:00Z') },
  { label: '0.5.3', releasedAt: new Date('2026-02-10T00:00:00Z') },
  { label: '0.5.5', releasedAt: new Date('2026-03-10T00:00:00Z') },
]

const subjects = [
  'stash tab',
  'vendor window',
  'minimap',
  'party list',
  'skill bar',
  'map device',
  'waystone preview',
  'passive tree',
  'item filter',
  'chat box',
  'trade window',
  'quest log',
  'loot label',
  'flask slot',
]

const faults = [
  'flickered after a resize',
  'kept an old tooltip',
  'showed the wrong colour',
  'ignored a second click',
  'scrolled past the last row',
  'lost its position after a relog',
  'drew over the health globe',
  'showed a blank name',
  'repeated a line twice',
  'cut off a wide title',
  'kept a stale icon',
  'opened behind another panel',
  'played a sound twice',
  'forgot its last setting',
  'jumped to the top of the list',
  'showed a number without a unit',
  'stayed empty until a refresh',
  'clipped the last letter',
  'moved after a zoom',
  'lost focus on a click',
]

/** Made-up fix lines; `extra` replaces the line at the given index. */
function bugFixes(count: number, extra: Record<number, string>): string {
  const lines = Array.from(
    { length: count },
    (_, index) =>
      extra[index] ??
      `Fixed the ${subjects[index % subjects.length] ?? ''} that ${
        faults[Math.floor(index / subjects.length) % faults.length] ?? ''
      }.`,
  )
  return lines.map(line => `- ${line}`).join('\n')
}

const freezeText =
  'Cold damage adds freeze buildup to a monster. When the buildup passes its threshold the monster freezes for a short time. Freeze buildup works against rare monsters at half strength, and bosses resist it.'

const base = {
  source: 'fixture',
  language: 'en',
  fetchedAt: new Date('2026-12-06T00:00:00Z'),
}

export const docs: DocInput[] = [
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'pn-0.5.0',
    title: 'Content Update 0.5.0 — Example League',
    url: 'https://news.example.com/0-5-0',
    author: 'Example Staff',
    gameVersion: '0.5.0',
    publishedAt: new Date('2026-01-10T00:00:00Z'),
    body: [
      '# Content Update 0.5.0 — Example League',
      '## Breach\n\nBreach rings now open from the edge of the atlas. Breach rings appear in the early maps and drop splinters of the lord of the domain. A player can open a ring at any time and fight the monsters inside.',
      '## Ritual\n\nThe Ritual altar offers a tribute of rare monsters. Tribute rewards grow with each defeated wave. The altar remembers the tribute of the last map. A new tribute list shows the next favours.',
      `## Bug Fixes\n\n${bugFixes(270, {
        40: 'Fixed a crash that could happen when the map device closed.',
        200: 'Fixed the hideout decoration list showing a stale preview.',
      })}`,
    ].join('\n\n'),
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'pn-0.5.3',
    title: '0.5.3 Patch Notes',
    url: 'https://news.example.com/0-5-3',
    author: 'Example Staff',
    gameVersion: '0.5.3',
    publishedAt: new Date('2026-02-10T00:00:00Z'),
    body: [
      '## Breach Changes\n\nBreach monsters were nerfed in the early maps: they carry less life and give fewer splinters. The lord of the domain is no longer guaranteed.',
      '## Endgame Changes\n\nMap bosses drop more currency. Freezing a boss builds up more slowly.',
      `## Bug Fixes\n\n${bugFixes(70, {
        10: 'Fixed a crash that could happen when the map device closed.',
        30: 'Fixed a crash after a party member left.',
        50: 'Fixed a crash when a vendor window closed.',
      })}`,
    ].join('\n\n'),
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'hf-0.5.3-1',
    title: '0.5.3 Hotfix 1',
    url: 'https://news.example.com/0-5-3-hotfix-1',
    gameVersion: '0.5.3',
    publishedAt: new Date('2026-02-12T00:00:00Z'),
    body: '# 0.5.3 Hotfix 1\n\nFixed a crash in the party list. Fixed a second crash in the quest log. Fixed a third crash when entering a map. Fixed the quest log scrolling past the last row and the party list repeating a line.',
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'hf-0.5.3-2',
    title: '0.5.3 Hotfix 2',
    url: 'https://news.example.com/0-5-3-hotfix-2',
    gameVersion: '0.5.3',
    publishedAt: new Date('2026-02-14T00:00:00Z'),
    body: '# 0.5.3 Hotfix 2\n\nFixed an instance crash related to the hideout decoration shop.',
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'hf-0.5.3-3',
    title: '0.5.3 Hotfix 3',
    url: 'https://news.example.com/0-5-3-hotfix-3',
    gameVersion: '0.5.3',
    publishedAt: new Date('2026-02-16T00:00:00Z'),
    body: '# 0.5.3 Hotfix 3\n\nFixed a crash when opening the stash.',
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'pn-0.5.5',
    title: '0.5.5 Patch Notes',
    url: 'https://news.example.com/0-5-5',
    author: 'Example Staff',
    gameVersion: '0.5.5',
    publishedAt: new Date('2026-03-10T00:00:00Z'),
    body: [
      '# 0.5.5 Patch Notes',
      '## Ritual\n\nThe Ritual altar offers a tribute of rare monsters. Tribute rewards grow with each defeated wave. The altar remembers the last map. A new tribute list shows the next favours. Each wave is harder than the last.',
    ].join('\n\n'),
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'hf-0.5.5-1',
    title: '0.5.5 Hotfix 1',
    url: 'https://news.example.com/0-5-5-hotfix-1',
    gameVersion: '0.5.5',
    publishedAt: new Date('2026-03-15T00:00:00Z'),
    body: '# 0.5.5 Hotfix 1\n\nFixed a crash when the trade window closed.',
  },
  {
    ...base,
    kind: 'patch_note',
    sourceKey: 'hf-0.5.5-2',
    title: '0.5.5 Hotfix 2',
    url: 'https://news.example.com/0-5-5-hotfix-2',
    gameVersion: '0.5.5',
    publishedAt: new Date('2026-03-20T00:00:00Z'),
    body: '# 0.5.5 Hotfix 2\n\nFixed the minimap drawing over the health globe.',
  },
  {
    ...base,
    kind: 'note',
    sourceKey: 'note-freeze',
    title: 'Freeze buildup',
    status: 'reviewed',
    publishedAt: new Date('2026-01-05T00:00:00Z'),
    url: 'https://kb.example.com/freeze',
    body: `# Freeze buildup\n\n${freezeText}`,
    summary: `# Freeze buildup\n\n${freezeText}`,
  },
  {
    ...base,
    kind: 'note',
    sourceKey: 'note-armour',
    title: 'Armour',
    status: 'reviewed',
    publishedAt: new Date('2026-01-06T00:00:00Z'),
    url: 'https://kb.example.com/armour',
    body: '# Armour\n\nArmour reduces the physical damage you take from every attack. Its value falls off against large blows, so a high rating protects best against many small attacks.',
  },
  {
    ...base,
    kind: 'video',
    sourceKey: 'video-freeze',
    title: 'Freeze buildup',
    status: 'unreviewed',
    author: 'Example Creator',
    publishedAt: new Date('2026-03-01T00:00:00Z'),
    url: 'https://video.example.com/watch?v=freeze',
    summary: `# Freeze buildup\n\n${freezeText}`,
  },
  {
    ...base,
    kind: 'video',
    sourceKey: 'video-league-start',
    title: 'Example League starter guide',
    status: 'unreviewed',
    author: 'Example Creator',
    publishedAt: new Date('2026-02-20T00:00:00Z'),
    url: 'https://video.example.com/watch?v=start',
    summary:
      '# League start farming strategy\n\n## Currency farming\n\nOpen the first maps in a row and sell every rare drop. Spend the first currency on a stash tab.\n\n## First day plan\n\nFarm the early bosses, then move to the next tier.',
  },
  {
    ...base,
    kind: 'video',
    sourceKey: 'video-pt',
    title: 'Como funciona o gelo',
    language: 'pt',
    status: 'unreviewed',
    author: 'Criador Exemplo',
    publishedAt: new Date('2026-02-25T00:00:00Z'),
    url: 'https://video.example.com/watch?v=gelo',
    summary:
      '# Congelamento\n\nO congelamento acontece quando o acúmulo de gelo passa do limite do monstro.',
  },
  {
    ...base,
    kind: 'guide_link',
    sourceKey: 'guide-1',
    title: 'Warrior leveling route',
    language: 'en',
    url: 'https://guides.example.com/warrior-leveling',
    meta: {
      site: 'guides.example.com',
      class: 'Warrior',
      skill: 'Cleave',
      guideType: 'leveling',
      rank: 'Tier A',
      relevance: 'high',
      risk: 'low',
      note: 'Steady route with a slow start.',
    },
  },
  {
    ...base,
    kind: 'guide_link',
    sourceKey: 'guide-2',
    title: 'Mage endgame route',
    language: 'en',
    url: 'https://guides.example.com/mage-endgame',
    meta: {
      site: 'guides.example.com',
      class: 'Mage',
      skill: 'Spark',
      guideType: 'endgame',
      rank: 'Tier S',
      relevance: 'medium',
      risk: 'high',
      note: 'Needs a strong weapon before maps.',
    },
  },
]
