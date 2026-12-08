import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import {
  GUIDE_LINK_CAPS,
  guideLinkListSchema,
  guideLinkListSchemaOf,
  GUIDE_TYPES,
  guideLinkKey,
  guideLinkSite,
  parseGuideLinkList,
  type GuideLinkListResult,
} from './guide-link.ts'

const URL_A = 'https://guides.example.com/poe2/spark'
const minimal = { url: URL_A, title: 'Spark Stormweaver', guideType: 'build' }

function parse(links: unknown[], extra: Record<string, unknown> = {}) {
  return parseGuideLinkList({ links, ...extra })
}

function hostOf(length: number): string {
  const label = 'h'.repeat(63)
  return `${label}.${label}.${label}.${'h'.repeat(length - 192)}`
}

function problems(result: GuideLinkListResult) {
  if (result.ok) throw new Error('expected the list to be refused')
  return result.problems
}

function list(result: GuideLinkListResult) {
  if (!result.ok) {
    throw new Error(`expected the list to parse: ${JSON.stringify(result)}`)
  }
  return result.list
}

describe('parseGuideLinkList', () => {
  test('G1 a link with url, title and guideType parses; optional fields stay absent', () => {
    const [link] = list(parse([minimal])).links
    expect(link).toEqual(minimal)
    expect(Object.keys(link ?? {})).toEqual(['url', 'title', 'guideType'])
  })

  test('G2 a full link keeps url, title, author, class, ascendancy, skill, guideType, gameVersion, rank, relevance, risk and note', () => {
    const [link] = list(
      parse([
        {
          url: ` ${URL_A} `,
          title: ' Spark Stormweaver ',
          author: ' Someone ',
          class: 'Sorceress',
          ascendancy: 'Stormweaver',
          skill: 'Spark',
          guideType: 'league start',
          gameVersion: '0.5.5',
          rank: 'Tier S',
          relevance: 'high',
          risk: 'medium',
          note: ' Strong clear, slow bosses. ',
        },
      ]),
    ).links
    expect(link).toEqual({
      url: URL_A,
      title: 'Spark Stormweaver',
      author: 'Someone',
      class: 'Sorceress',
      ascendancy: 'Stormweaver',
      skill: 'Spark',
      guideType: 'league start',
      gameVersion: '0.5.5',
      rank: 'Tier S',
      relevance: 'high',
      risk: 'medium',
      note: 'Strong clear, slow bosses.',
    })
  })

  test.each(['summary', 'body', 'text'])(
    'G3 a link with %s is refused, the key named at the link path',
    key => {
      const [problem, ...rest] = problems(parse([{ ...minimal, [key]: 'x' }]))
      expect(rest).toEqual([])
      expect(problem?.path).toEqual(['links', 0])
      expect(problem?.message).toContain(`"${key}"`)
    },
  )

  test('G4 a note of 280 characters parses, 281 is refused', () => {
    expect(parse([{ ...minimal, note: 'n'.repeat(280) }]).ok).toBe(true)
    expect(problems(parse([{ ...minimal, note: 'n'.repeat(281) }]))).toEqual([
      expect.objectContaining({ path: ['links', 0, 'note'] }),
    ])
  })

  test('G5 a title empty after trim is refused', () => {
    expect(problems(parse([{ ...minimal, title: '   ' }]))).toEqual([
      expect.objectContaining({ path: ['links', 0, 'title'] }),
    ])
  })

  test.each(
    Object.entries(GUIDE_LINK_CAPS).filter(
      ([field]) => field !== 'url' && field !== 'gameVersion',
    ),
  )('G6 %s one over its cap of %i is refused', (field, cap) => {
    const result = parse([{ ...minimal, [field]: 'x'.repeat(cap + 1) }])
    expect(problems(result)).toEqual([
      expect.objectContaining({ path: ['links', 0, field] }),
    ])
  })

  test('G6 a url and a gameVersion over their caps are refused', () => {
    const longUrl = `https://guides.example.com/${'a'.repeat(GUIDE_LINK_CAPS.url)}`
    expect(problems(parse([{ ...minimal, url: longUrl }]))[0]?.path).toEqual([
      'links',
      0,
      'url',
    ])
    const longVersion = `0.5.5 ${'x'.repeat(GUIDE_LINK_CAPS.gameVersion)}`
    expect(
      problems(parse([{ ...minimal, gameVersion: longVersion }]))[0]?.path,
    ).toEqual(['links', 0, 'gameVersion'])
  })

  test.each([
    ['G7 http', 'http://guides.example.com/x', 'https'],
    ['G8 credentials', 'https://u:p@guides.example.com/x', 'password'],
    ['G9 not a URL', 'guides.example.com/x', 'URL'],
  ])('%s is refused', (_name, url, word) => {
    const [problem] = problems(parse([{ ...minimal, url }]))
    expect(problem?.path).toEqual(['links', 0, 'url'])
    expect(problem?.message).toContain(word)
  })

  test('G10 an unknown guide type is refused, the allowed types listed', () => {
    const [problem] = problems(parse([{ ...minimal, guideType: 'guide' }]))
    expect(problem?.path).toEqual(['links', 0, 'guideType'])
    for (const type of GUIDE_TYPES) expect(problem?.message).toContain(type)
  })

  test('G11 relevance and risk take high, medium or low only', () => {
    expect(problems(parse([{ ...minimal, relevance: 'very high' }]))).toEqual([
      expect.objectContaining({ path: ['links', 0, 'relevance'] }),
    ])
    expect(parse([{ ...minimal, risk: 'low' }]).ok).toBe(true)
  })

  test('G12 an empty list is refused', () => {
    expect(problems(parse([]))).toEqual([
      { path: ['links'], message: 'the list is empty' },
    ])
  })

  test('G13 501 links are refused', () => {
    const links = Array.from({ length: 501 }, (_, i) => ({
      ...minimal,
      url: `${URL_A}/${String(i)}`,
    }))
    expect(problems(parse(links))[0]?.path).toEqual(['links'])
  })

  test('G13 a list schema with a smaller cap refuses one link over it and still refuses duplicates', () => {
    const schema = guideLinkListSchemaOf(2)
    const links = [0, 1, 2].map(i => ({
      ...minimal,
      url: `${URL_A}/${String(i)}`,
    }))
    expect(schema.safeParse({ links: links.slice(0, 2) }).success).toBe(true)
    expect(schema.safeParse({ links }).success).toBe(false)
    expect(schema.safeParse({ links: [minimal, minimal] }).success).toBe(false)
  })

  test.each([
    ['G14 only the fragment differs', `${URL_A}#a`, `${URL_A}#b`],
    [
      'G15 only the host case differs',
      URL_A,
      URL_A.replace('guides', 'GUIDES'),
    ],
    [
      'G16 www. and a trailing slash',
      'https://www.guides.example.com/a/',
      'https://guides.example.com/a',
    ],
  ])('%s: refused as the same link', (_name, first, second) => {
    const found = problems(
      parse(
        [
          minimal,
          { ...minimal, url: first },
          { ...minimal, url: second },
        ].slice(1),
      ),
    )
    expect(found).toEqual([
      {
        path: ['links', 1],
        message: 'links[1] is the same link as links[0]',
      },
    ])
  })

  test('G17 the same path with another query is two links', () => {
    const result = parse([
      { ...minimal, url: `${URL_A}?tab=1` },
      { ...minimal, url: `${URL_A}?tab=2` },
    ])
    expect(list(result).links).toHaveLength(2)
  })

  test('G18 links to the links-only sites are accepted', () => {
    const result = parse([
      { ...minimal, url: 'https://maxroll.gg/poe2/build-guides/spark' },
      { ...minimal, url: 'https://mobalytics.gg/poe-2/builds/spark' },
    ])
    expect(list(result).links).toHaveLength(2)
  })

  test.each([
    ['0.5', '0.5.0'],
    ['1.0', '1.0.0'],
    ['0.5.5', '0.5.5'],
  ])('G19 gameVersion %s is stored as %s', (label, version) => {
    const [link] = list(parse([{ ...minimal, gameVersion: label }])).links
    expect(link?.gameVersion).toBe(version)
  })

  test('G19 a gameVersion with no version number is refused with the label error', () => {
    expect(problems(parse([{ ...minimal, gameVersion: 'latest' }]))).toEqual([
      {
        path: ['links', 0, 'gameVersion'],
        message: 'game version label "latest": no version number',
      },
    ])
  })

  test('G20 every problem of every link is reported', () => {
    const result = parse([
      minimal,
      { ...minimal, url: `${URL_A}/2`, guideType: 'guide', risk: 'huge' },
      { ...minimal, url: `${URL_A}/3` },
    ])
    expect(problems(result).map(problem => problem.path)).toEqual([
      ['links', 1, 'guideType'],
      ['links', 1, 'risk'],
    ])
  })

  test('G21 a link with every field at its cap keeps its meta under 2,000 characters', () => {
    const host = hostOf(253)
    expect(host).toHaveLength(253)
    const url = `https://${host}/${'p'.repeat(GUIDE_LINK_CAPS.url - host.length - 9)}`
    expect(url).toHaveLength(GUIDE_LINK_CAPS.url)
    const [link] = list(
      parse([
        {
          url,
          title: 't'.repeat(GUIDE_LINK_CAPS.title),
          guideType: 'league start',
          author: 'a'.repeat(GUIDE_LINK_CAPS.author),
          class: 'c'.repeat(GUIDE_LINK_CAPS.class),
          ascendancy: 'a'.repeat(GUIDE_LINK_CAPS.ascendancy),
          skill: 's'.repeat(GUIDE_LINK_CAPS.skill),
          rank: 'r'.repeat(GUIDE_LINK_CAPS.rank),
          relevance: 'medium',
          risk: 'medium',
          note: 'n'.repeat(GUIDE_LINK_CAPS.note),
        },
      ]),
    ).links
    if (link === undefined) throw new Error('no link')
    const meta = {
      site: guideLinkSite(link.url),
      class: link.class,
      ascendancy: link.ascendancy,
      skill: link.skill,
      guideType: link.guideType,
      rank: link.rank,
      relevance: link.relevance,
      risk: link.risk,
      note: link.note,
    }
    expect(JSON.stringify(meta).length).toBeLessThan(2000)
  })

  test('G22 a key beside links is refused at the root', () => {
    expect(problems(parse([minimal], { status: 'reviewed' }))).toEqual([
      expect.objectContaining({ path: [] }),
    ])
    expect(
      problems(parse([minimal], { status: 'reviewed' }))[0]?.message,
    ).toContain('"status"')
  })

  test.each([
    ['a NUL', '\u0000'],
    ['a newline', '\n'],
    ['a tab', '\t'],
    ['a carriage return', '\r'],
    ['an escape', '\u001b'],
    ['a DEL', '\u007f'],
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
    ['a right-to-left override', '\u202e'],
    ['a zero-width space', '\u200b'],
    ['a lone surrogate', '\ud800'],
    ['a zero-width joiner', '\u200d'],
    ['a zero-width non-joiner', '\u200c'],
    ['a byte order mark', '\ufeff'],
    ['a soft hyphen', '\u00ad'],
  ])('G23 %s in a string is refused, even at its end', (_name, char) => {
    for (const field of ['title', 'note', 'author']) {
      for (const value of [`a${char}b`, `ab${char}`]) {
        const found = problems(parse([{ ...minimal, [field]: value }]))
        expect(found[0]?.path).toEqual(['links', 0, field])
      }
    }
    expect(
      problems(parse([{ ...minimal, url: `${URL_A}${char}` }]))[0]?.path,
    ).toEqual(['links', 0, 'url'])
  })

  test('G23 the JSON schema carries no pattern: the one-line check stays in the parser', () => {
    const schema = z.toJSONSchema(guideLinkListSchema, { io: 'input' })
    expect(JSON.stringify(schema)).not.toContain('"pattern"')
  })

  test('G25 a url whose encoded form is over the cap is refused, naming the cap', () => {
    const typed = `${URL_A}/${'\u00fc'.repeat(400)}`
    expect(typed.length).toBeLessThan(GUIDE_LINK_CAPS.url)
    expect(new URL(typed).href.length).toBeGreaterThan(GUIDE_LINK_CAPS.url)
    const [problem] = problems(parse([{ ...minimal, url: typed }]))
    expect(problem?.path).toEqual(['links', 0, 'url'])
    expect(problem?.message).toContain('2048')
    const fits = `${URL_A}/${'\u00fc'.repeat(300)}`
    expect(new URL(fits).href.length).toBeLessThanOrEqual(GUIDE_LINK_CAPS.url)
    expect(parse([{ ...minimal, url: fits }]).ok).toBe(true)
  })

  test('G24 a host of 254 characters is refused, 253 accepted', () => {
    const host253 = hostOf(253)
    const host254 = hostOf(254)
    expect(parse([{ ...minimal, url: `https://${host253}/` }]).ok).toBe(true)
    const [problem] = problems(
      parse([{ ...minimal, url: `https://${host254}/` }]),
    )
    expect(problem?.path).toEqual(['links', 0, 'url'])
    expect(problem?.message).toContain('253')
  })

  test('a value that is not an object is refused', () => {
    expect(parseGuideLinkList('links').ok).toBe(false)
    expect(parseGuideLinkList(null).ok).toBe(false)
  })
})

describe('guideLinkKey and guideLinkSite', () => {
  test.each([
    [
      'K1',
      'https://Maxroll.GG/poe2/x#frag',
      'https://maxroll.gg/poe2/x',
      'maxroll.gg',
    ],
    [
      'K2',
      'https://www.maxroll.gg/poe2/x/',
      'https://maxroll.gg/poe2/x',
      'maxroll.gg',
    ],
    ['K3', 'https://maxroll.gg/', 'https://maxroll.gg/', 'maxroll.gg'],
    [
      'K4',
      'https://maxroll.gg/poe2/x?tab=2',
      'https://maxroll.gg/poe2/x?tab=2',
      'maxroll.gg',
    ],
    [
      'K5',
      'https://maxroll.gg./poe2/x',
      'https://maxroll.gg/poe2/x',
      'maxroll.gg',
    ],
    ['K6', 'https://maxroll.gg:443/x', 'https://maxroll.gg/x', 'maxroll.gg'],
    [
      'K7',
      'https://poe2.mobalytics.gg/x',
      'https://poe2.mobalytics.gg/x',
      'poe2.mobalytics.gg',
    ],
    [
      'K8',
      'https://www.youtube.com/watch?v=abc',
      'https://youtube.com/watch?v=abc',
      'youtube.com',
    ],
    [
      'K9',
      'https://guides.example.com:8443/x',
      'https://guides.example.com:8443/x',
      'guides.example.com',
    ],
  ])('%s %s → %s, %s', (_id, url, key, site) => {
    expect(guideLinkKey(url)).toBe(key)
    expect(guideLinkSite(url)).toBe(site)
  })
})
