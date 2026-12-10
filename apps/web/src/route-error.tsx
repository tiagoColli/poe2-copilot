import type { ErrorComponentProps } from '@tanstack/react-router'

/** What a page shows when it throws while rendering: the rest of the app keeps working. */
export function RouteError({ reset }: ErrorComponentProps) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 p-6 text-sm">
      <p>Something went wrong showing this page.</p>
      <button type="button" className="underline" onClick={reset}>
        Try again
      </button>
      <a href="/" className="underline">
        Back to the list
      </a>
    </div>
  )
}
