import type { MemoryRow, UserData } from '@poe2/db/chat'
import type { MemoryEntry } from '@poe2/shapes'
import { sendJson } from '../http-json.ts'
import { ApiError, type ApiRoute } from './api.ts'

/** What the memory routes read and write of the user's data layer. */
export type MemoryData = {
  memory: Pick<UserData['memory'], 'list' | 'remove'>
}

function toEntry(row: MemoryRow): MemoryEntry {
  return {
    id: row.id,
    text: row.text,
    league: row.league,
    leagueEnded: row.leagueEnded,
    createdAt: row.createdAt.toISOString(),
  }
}

/** The signed-in user's memory list and its delete. */
export function memoryRoutes(): ApiRoute<MemoryData>[] {
  return [
    {
      method: 'GET',
      pattern: '/api/memory',
      access: 'session',
      handle: async ({ res, data }) => {
        sendJson(res, 200, (await data.memory.list()).map(toEntry))
      },
    },
    {
      method: 'DELETE',
      pattern: '/api/memory/:id',
      access: 'session',
      handle: async ({ res, data, params }) => {
        if (!(await data.memory.remove(params.id ?? ''))) {
          throw new ApiError(404, 'not_found')
        }
        res.writeHead(204).end()
      },
    },
  ]
}
