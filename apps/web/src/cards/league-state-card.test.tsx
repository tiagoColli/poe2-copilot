import type { LeagueStateResult } from '@poe2/shapes'
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { fixtures } from './fixtures'
import { LeagueStateCard } from './league-state-card'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const base = fixtures['league_state'] as LeagueStateResult

function show(overrides: Partial<LeagueStateResult> = {}) {
  return render(
    <LeagueStateCard now={NOW} output={{ ...base, ...overrides }} />,
  )
}

describe('LeagueStateCard', () => {
  test('draws the league state card from the recorded result', () => {
    show()
    expect(screen.getAllByText('Forbidden Rites').length).toBeGreaterThan(0)
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.getByText('Day 12')).toBeInTheDocument()
    expect(screen.getByText(/Started Sep 4, 2026/)).toBeInTheDocument()
    expect(screen.getByText('Game version 0.5.5')).toBeInTheDocument()
    expect(screen.getByText('league list')).toBeInTheDocument()
  })

  test('an unknown start date shows no day', () => {
    show({ day: null, startsAt: null, startsAtEstimated: null })
    expect(screen.getByText('Start date unknown')).toBeInTheDocument()
    expect(screen.queryByText(/^Day /)).toBeNull()
  })

  test('a start date that does not parse still draws the card', () => {
    show({ startsAt: 'not a date' })
    expect(screen.getByText('Start date unreadable')).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
  })

  test('an estimated date is tagged', () => {
    show({ startsAtEstimated: true })
    expect(screen.getByText('estimated')).toBeInTheDocument()
  })

  test('an inactive league says so', () => {
    show({ active: false })
    expect(screen.getByText('Not active')).toBeInTheDocument()
  })

  test('no game version, no version line', () => {
    show({ gameVersion: null })
    expect(screen.queryByText(/^Game version/)).toBeNull()
  })

  test('the day comes from the output', () => {
    show({ day: 31 })
    expect(screen.getByText('Day 31')).toBeInTheDocument()
  })
})
