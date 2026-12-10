import { QueryCache, QueryClient, MutationCache } from '@tanstack/react-query'
import { ApiFailure, SignedOut } from '../api/conversations'

/** A refused or missing request will not change by asking again. */
function shouldRetry(failures: number, error: Error, retry: number): boolean {
  if (error instanceof SignedOut) return false
  if (error instanceof ApiFailure && error.status >= 400 && error.status < 500)
    return false
  return failures < retry
}

export function createQueryClient({
  retry = 1,
  onSignedOut,
}: {
  retry?: number | false
  /** Called when any call answers 401. */
  onSignedOut?: () => void
} = {}): QueryClient {
  const handle = (error: Error) => {
    if (error instanceof SignedOut) onSignedOut?.()
  }
  return new QueryClient({
    queryCache: new QueryCache({ onError: handle }),
    mutationCache: new MutationCache({ onError: handle }),
    defaultOptions: {
      queries: {
        retry: (failures, error) =>
          retry !== false && shouldRetry(failures, error, retry),
      },
    },
  })
}
