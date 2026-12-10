import { render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { CardBoundary } from './card-boundary'

function Bad(): never {
  throw new Error('bad card')
}

describe('CardBoundary', () => {
  test('draws the fallback when the card throws, and the card otherwise', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <CardBoundary fallback={<p>fallback</p>}>
        <Bad />
      </CardBoundary>,
    )
    quiet.mockRestore()
    expect(screen.getByText('fallback')).toBeInTheDocument()
    render(
      <CardBoundary fallback={<p>fallback</p>}>
        <p>fine</p>
      </CardBoundary>,
    )
    expect(screen.getByText('fine')).toBeInTheDocument()
  })
})
