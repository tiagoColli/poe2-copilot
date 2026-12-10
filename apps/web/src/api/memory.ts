import { memoryEntrySchema, type MemoryEntry } from '@poe2/shapes'
import { ApiFailure, SignedOut } from './conversations'

export const memoryPath = '/api/memory'

export const memoryKey = ['memory'] as const

function check(response: Response): Response {
  if (response.status === 401) throw new SignedOut()
  if (!response.ok) throw new ApiFailure(response.status)
  return response
}

/** The signed-in user's saved memories, newest first. */
export async function listMemory(): Promise<MemoryEntry[]> {
  const response = check(
    await fetch(memoryPath, { credentials: 'same-origin' }),
  )
  const parsed = memoryEntrySchema
    .array()
    .safeParse(await response.json().catch(() => null))
  if (!parsed.success) throw new ApiFailure(response.status, 'bad_response')
  return parsed.data
}

export async function deleteMemory(id: string): Promise<void> {
  check(
    await fetch(`${memoryPath}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    }),
  )
}
