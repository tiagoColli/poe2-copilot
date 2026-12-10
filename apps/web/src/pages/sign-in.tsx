import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'

// Codes the server redirects back with. Anything else gets the generic text:
// the URL is attacker-controlled, so its description is never shown.
const MESSAGES: Record<string, string> = {
  not_invited: 'This Google account is not on the invite list.',
  email_verified_required:
    'Google says this email address is not verified, so it cannot be used.',
}

const GENERIC = 'We could not sign you in. Try again.'

export function messageFor(code: string): string {
  return Object.hasOwn(MESSAGES, code) ? (MESSAGES[code] ?? GENERIC) : GENERIC
}

export function SignIn({ error }: { error?: string | undefined }) {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">Sign in</h1>
      <p>
        Sign in with an invited Google account. Admins can read conversations.
      </p>
      {error !== undefined && error !== '' ? (
        <p role="alert" className="text-destructive">
          {messageFor(error)}
        </p>
      ) : null}
      <Button
        onClick={() => {
          void authClient.signIn.social({
            provider: 'google',
            callbackURL: '/',
            errorCallbackURL: '/sign-in',
          })
        }}
      >
        Sign in with Google
      </Button>
    </main>
  )
}
