import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { createAppRouter } from './app'
import { RouteError } from './route-error'

describe('RouteError', () => {
  test('says something went wrong and offers to try again', async () => {
    const reset = vi.fn()
    render(
      <RouteError
        error={new Error('boom')}
        reset={reset}
        info={{ componentStack: '' }}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain('went wrong')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reset).toHaveBeenCalled()
  })

  test('the app router uses it for every route', () => {
    expect(createAppRouter().options.defaultErrorComponent).toBe(RouteError)
  })
})
