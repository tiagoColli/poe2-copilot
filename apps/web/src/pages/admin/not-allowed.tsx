import { ApiFailure } from '@/api/conversations'

/** What an admin page says when its call failed: "Not allowed" for a 403, a plain line otherwise. */
export function AdminError({ error, what }: { error: unknown; what: string }) {
  const forbidden = error instanceof ApiFailure && error.status === 403
  return (
    <p role="alert" className="text-destructive">
      {forbidden ? 'Not allowed' : `Could not load ${what}.`}
    </p>
  )
}
