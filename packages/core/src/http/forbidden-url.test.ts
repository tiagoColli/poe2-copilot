import { describe, expect, test } from 'vitest'
import {
  DENIED_HOSTS,
  deniedHostOf,
  isDeniedHost,
  isForbiddenUrl,
} from './forbidden-url.ts'

describe('isForbiddenUrl', () => {
  test.each([
    ['F1', 'https://www.pathofexile.com/forum/view-thread/1', true],
    ['F2', 'https://pathofexile.com/forum', true],
    ['F3', 'https://www.pathofexile.com/FORUM/view-forum/2212', true],
    ['F4', 'https://www.pathofexile.com/%66orum/view-thread/1', true],
    ['F5', 'https://www.pathofexile.com//forum/view-thread/1', true],
    ['F6', 'https://www.pathofexile.com/api/trade2/data/stats', false],
    ['F7', 'https://www.pathofexile.com/forumx', false],
    ['F8', 'https://www.pathofexile2.com/forum/view-thread/1', true],
    ['F9', 'https://evil.example/pathofexile.com/forum', false],
    ['F10', 'https://www.pathofexile.com./forum', true],
    ['F11', 'https://ru.pathofexile.com/forum/view-thread/1', true],
    ['F12', 'https://pathofexile.com.evil.example/forum', false],
    ['F13', 'https://gggtracker.com/activity.json', false],
    ['F14', 'https://www.pathofexile.com/forum/../api/x', false],
    ['F15', 'https://www.pathofexile.com/%E0%A4%A', false],
    ['F16', 'https://www.pathofexile.com/forum?x=1#y', true],
    ['F17', 'not a url', false],
    ['F18', 'https://www.pathofexile.com/forum/%E0%A4%A', true],
    ['F19', 'https://www.pathofexile.com/%66orum/%E0%A4%A', true],
    ['F20', 'https://www.pathofexile.com/%66orum/%', true],
    ['F21', 'https://www.pathofexile.com/forum;x/view-thread/1', true],
    ['F22', 'https://www.pathofexile.com/%5cforum', true],
    ['F23', 'https://www.pathofexile.com/forum%00', true],
    ['F24', 'https://www.pathofexile.com/a%2F..%2Fforum', true],
    ['F25', 'https://www.pathofexile.com/%2566orum', true],
    ['F26', 'https://www.pathofexile.com../forum', true],
    ['F27', 'https://www.pathofexile.com/api/forum', false],
    ['F28', 'https://www.pathofexile.com/forum.json', false],
  ])('%s %s → %s', (_id, url, expected) => {
    expect(isForbiddenUrl(url)).toBe(expected)
  })

  test('takes a URL object', () => {
    expect(isForbiddenUrl(new URL('https://pathofexile.com/forum'))).toBe(true)
  })
})

describe('isDeniedHost', () => {
  test.each([
    ['D1', 'https://maxroll.gg/poe2/api/pob', true],
    ['D2', 'https://MAXROLL.GG./poe2/api/pob', true],
    ['D3', 'https://www.maxroll.gg/poe2/x', true],
    ['D4', 'https://poe2.mobalytics.gg/x', true],
    ['D5', 'https://mobalytics.gg/poe-2/builds/x', true],
    ['D6', 'https://maxroll.gg:8443/x', true],
    ['D7', 'https://u:p@maxroll.gg/x', true],
    ['D8', 'http://maxroll.gg/x', true],
    ['D9', 'https://maxroll.gg.evil.example/', false],
    ['D10', 'https://notmaxroll.gg/', false],
    ['D11', 'https://evil.example/maxroll.gg', false],
    ['D12', 'https://maxroll.gg@evil.example/x', false],
    ['D13', 'https://evil.example/?u=https://maxroll.gg/', false],
    ['D14', 'not a url', false],
    ['D15', 'https://maxroll.gg../x', true],
    ['D17', 'https://maxroll%2Egg/x', true],
    ['D18', 'https://MOBALYTICS.GG/', true],
    ['D19', 'https://127.0.0.1/', false],
    ['D20', 'https://gg/', false],
    ['D21', 'https://maxroll\uFF0Egg/x', true],
  ])('%s %s → %s', (_id, url, expected) => {
    expect(isDeniedHost(url)).toBe(expected)
  })

  test('D16 takes a URL object', () => {
    expect(isDeniedHost(new URL('https://maxroll.gg/'))).toBe(true)
  })

  test.each(DENIED_HOSTS)(
    'each denied host is refused with its subdomains: %s',
    host => {
      expect(isDeniedHost(`https://${host}/x`)).toBe(true)
      expect(isDeniedHost(`https://www.${host}/x`)).toBe(true)
      expect(isDeniedHost(`https://a.b.${host}/x`)).toBe(true)
      expect(isDeniedHost(`https://not${host}/x`)).toBe(false)
      expect(isDeniedHost(`https://${host}.evil.example/x`)).toBe(false)
    },
  )

  test('deniedHostOf returns the normalised host', () => {
    expect(deniedHostOf('https://WWW.Maxroll.GG./x')).toBe('www.maxroll.gg')
    expect(deniedHostOf('https://evil.example/')).toBeUndefined()
    expect(deniedHostOf('not a url')).toBeUndefined()
  })
})
