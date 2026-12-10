import { createFileRoute } from '@tanstack/react-router'
import { SignIn } from '@/pages/sign-in'

export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === 'string' ? { error: search.error } : {},
  component: function SignInRoute() {
    const { error } = Route.useSearch()
    return <SignIn error={error} />
  },
})
