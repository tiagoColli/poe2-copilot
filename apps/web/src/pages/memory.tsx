import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { deleteMemory, listMemory, memoryKey } from '@/api/memory'
import { Button } from '@/components/ui/button'

const DAY = new Intl.DateTimeFormat('en-CA', {
  dateStyle: 'short',
  timeZone: 'UTC',
})

/** What the chat remembers about you: the list, with a delete per entry. */
export function MemoryPage() {
  const client = useQueryClient()
  const list = useQuery({ queryKey: memoryKey, queryFn: listMemory })
  const remove = useMutation({
    mutationFn: deleteMemory,
    onSuccess: () => client.invalidateQueries({ queryKey: memoryKey }),
  })

  return (
    <section className="mx-auto flex max-w-2xl flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">Memory</h1>
      <p className="text-sm">
        Notes the chat keeps about you across conversations. Deleting an entry
        removes it from your chats too; summaries of past chats may still
        mention it.
      </p>
      {list.isError ? (
        <p role="alert" className="text-destructive">
          Could not load your memory.
        </p>
      ) : null}
      {remove.isError ? (
        <p role="alert" className="text-destructive">
          Could not delete that entry.
        </p>
      ) : null}
      {list.isSuccess && list.data.length === 0 ? (
        <p>Nothing saved yet. Ask the chat to remember something.</p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {(list.data ?? []).map(entry => (
          <li
            key={entry.id}
            className="flex items-start justify-between gap-4 rounded border p-3"
          >
            <div className="flex flex-col gap-1">
              <span>{entry.text}</span>
              <span className="text-muted-foreground text-xs">
                {DAY.format(new Date(entry.createdAt))}
                {entry.league === null ? '' : ` · ${entry.league}`}
                {entry.leagueEnded
                  ? ' · league ended, not loaded in chats'
                  : ''}
              </span>
            </div>
            <Button
              variant="outline"
              disabled={remove.isPending}
              aria-label={`Delete: ${entry.text}`}
              onClick={() => {
                remove.mutate(entry.id)
              }}
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
