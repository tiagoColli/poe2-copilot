import type { Origin } from '@poe2/shapes'
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { formatAge } from './format-age'
import { OriginList } from './origin-list'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString()

function show(origins: Origin[]) {
  return render(<OriginList origins={origins} now={NOW} />)
}

describe('OriginList', () => {
  test('shows the source, the age and the exact time in the title', () => {
    const time = ago(3 * 3600)
    show([{ source: 'poe.ninja', fetchedAt: time }])
    expect(screen.getByText('poe.ninja')).toBeInTheDocument()
    const stamp = screen.getByText('fetched 3 hours ago')
    expect(stamp).toHaveAttribute('title', time)
  })

  test('an imported origin says imported', () => {
    show([{ source: 'notes', importedAt: ago(3 * 3600) }])
    expect(screen.getByText('imported 3 hours ago')).toBeInTheDocument()
  })

  test.each(['unreviewed', 'stale'] as const)('labels a %s origin', status => {
    show([{ source: 'x', fetchedAt: ago(10), status }])
    expect(screen.getByText(status)).toBeInTheDocument()
  })

  test('has no label without a status', () => {
    show([{ source: 'x', fetchedAt: ago(10) }])
    expect(screen.queryByText('unreviewed')).toBeNull()
    expect(screen.queryByText('stale')).toBeNull()
  })

  test('shows the league and the game version when present, neither otherwise', () => {
    const { unmount } = show([
      {
        source: 'x',
        fetchedAt: ago(10),
        league: 'Rites',
        gameVersion: '0.5.5',
      },
    ])
    expect(screen.getByText('Rites')).toBeInTheDocument()
    expect(screen.getByText('game version 0.5.5')).toBeInTheDocument()
    unmount()
    show([{ source: 'x', fetchedAt: ago(10) }])
    expect(screen.queryByText(/game version/)).toBeNull()
  })

  test('shows every origin in the order given', () => {
    show([
      { source: 'a', fetchedAt: ago(10) },
      { source: 'b', fetchedAt: ago(10) },
      { source: 'c', fetchedAt: ago(10) },
    ])
    expect(
      screen.getAllByRole('listitem').map(item => item.textContent.slice(0, 1)),
    ).toEqual(['a', 'b', 'c'])
  })

  test('an empty list says there is no source information', () => {
    show([])
    expect(screen.getByText('No source information')).toBeInTheDocument()
  })

  test.each([
    [90, '1 minute ago'],
    [59, 'just now'],
    [0, 'just now'],
    [-120, 'just now'],
    [3 * 86_400, '3 days ago'],
  ])('%s seconds before now reads %s', (seconds, text) => {
    expect(formatAge(ago(seconds), NOW)).toBe(text)
  })

  test('a time that is not a date reads just now', () => {
    expect(formatAge('nonsense', NOW)).toBe('just now')
  })

  test.each([
    ['https://github.com/x', true],
    ['https://evil.example/x', false],
    ['http://github.com/x', false],
    ['mailto:x@evil.example', false],
    ['//github.com/x', false],
  ])('a url %s is a link: %s', (url, isLink) => {
    show([{ source: 'x', importedAt: ago(10), url }])
    expect(screen.queryByRole('link') !== null).toBe(isLink)
  })
})
