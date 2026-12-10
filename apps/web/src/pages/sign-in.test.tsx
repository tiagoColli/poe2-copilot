import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SignIn } from './sign-in'

const social = vi.hoisted(() => vi.fn())

vi.mock('@/lib/auth-client', () => ({
  authClient: { signIn: { social } },
}))

beforeEach(() => {
  social.mockReset()
})

describe('the sign-in page', () => {
  test('says that admins can read conversations', () => {
    render(<SignIn />)
    expect(
      screen.getByText(/admins can read conversations/i),
    ).toBeInTheDocument()
  })

  test('the button starts Google sign-in with the app callback and error URLs', async () => {
    render(<SignIn />)
    await userEvent.click(
      screen.getByRole('button', { name: /sign in with google/i }),
    )
    expect(social).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: '/',
      errorCallbackURL: '/sign-in',
    })
  })

  test('shows the not-invited message for not_invited', () => {
    render(<SignIn error="not_invited" />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      /not on the invite list/i,
    )
  })

  test('shows the unverified-email message', () => {
    render(<SignIn error="email_verified_required" />)
    expect(screen.getByRole('alert')).toHaveTextContent(/verified/i)
  })

  test('an unknown error code shows a generic message, never text from the URL', () => {
    render(<SignIn error="<b>haha</b> pwned" />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(/could not sign you in/i)
    expect(alert).not.toHaveTextContent('pwned')
  })

  test('shows no alert without an error', () => {
    render(<SignIn />)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
