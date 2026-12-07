import { describe, expect, test } from 'vitest'
import { isForbiddenUrl } from './forbidden-url.ts'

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
  ])('%s %s → %s', (_id, url, expected) => {
    expect(isForbiddenUrl(url)).toBe(expected)
  })

  test('takes a URL object', () => {
    expect(isForbiddenUrl(new URL('https://pathofexile.com/forum'))).toBe(true)
  })
})
