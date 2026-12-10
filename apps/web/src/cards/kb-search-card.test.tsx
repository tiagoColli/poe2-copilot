import type { KbSearchResults } from '@poe2/shapes'
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { fixtures } from './fixtures'
import { KbSearchCard } from './kb-search-card'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const base = fixtures['kb_search'] as KbSearchResults
const first = base.results[0] as KbSearchResults['results'][number]

function show(output: KbSearchResults) {
  return render(<KbSearchCard now={NOW} output={output} />)
}

describe('KbSearchCard', () => {
  test('draws the knowledge search card from the recorded result', () => {
    show(base)
    expect(screen.getAllByTestId('kb-row')).toHaveLength(5)
    expect(screen.getByText('Patch 0.5.5 notes')).toBeInTheDocument()
    expect(screen.getByText('older game version')).toBeInTheDocument()
    expect(
      screen.getByText('Sort the stash tab by league day.'),
    ).toBeInTheDocument()
    expect(screen.getAllByRole('list', { name: 'Sources' })).toHaveLength(1)
  })

  test('no results says so and still lists the origins', () => {
    show({ ...base, results: [], origins: [] })
    expect(screen.getByText('No documents matched')).toBeInTheDocument()
    expect(screen.getByText('No source information')).toBeInTheDocument()
  })

  test('shows the first five of twenty and counts the rest', () => {
    show({ ...base, results: Array.from({ length: 20 }, () => first) })
    expect(screen.getAllByTestId('kb-row')).toHaveLength(5)
    expect(screen.getByText('15 more')).toBeInTheDocument()
  })

  test('an unreviewed result shows its label and its note', () => {
    show(base)
    expect(screen.getAllByText('unreviewed').length).toBeGreaterThan(0)
    expect(screen.getByText(/not reviewed yet/i)).toBeInTheDocument()
  })

  test.each([
    ['https://github.com/x', true],
    ['https://evil.example/x', false],
    ['http://github.com/x', false],
    ['mailto:x@evil.example', false],
  ])('a result link %s is a link: %s', (url, isLink) => {
    show({ ...base, origins: [], results: [{ ...first, url }] })
    expect(screen.queryByRole('link') !== null).toBe(isLink)
    expect(screen.getByText(first.title)).toBeInTheDocument()
  })

  test('hostile title and snippet are text and fetch nothing', () => {
    const { container } = show({
      ...base,
      results: [
        {
          ...first,
          title: '<img src=x onerror=alert(1)>',
          snippet: '![x](https://evil.example/leak)',
        },
      ],
    })
    expect(container.querySelector('img')).toBeNull()
    expect(
      screen.getByText('![x](https://evil.example/leak)'),
    ).toBeInTheDocument()
  })

  test('a null url shows the title as text', () => {
    show({ ...base, origins: [], results: [{ ...first, url: null }] })
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText(first.title)).toBeInTheDocument()
  })

  test('a 5,000 character snippet is clipped with an ellipsis', () => {
    const { container } = show({
      ...base,
      results: [{ ...first, snippet: 's'.repeat(5000) }],
    })
    expect(container.textContent).toContain('…')
    expect(container.textContent.length).toBeLessThan(1000)
  })
})
