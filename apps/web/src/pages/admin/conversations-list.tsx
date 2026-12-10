import { useInfiniteQuery } from '@tanstack/react-query'
import { adminKeys, listAdminConversations } from '@/api/admin'
import { Button } from '@/components/ui/button'
import { formatUsd, formatWhen } from './format'
import { AdminError } from './not-allowed'

/** Every user's conversations, newest activity first. Stored text is shown as text only. */
export function ConversationsList() {
  const list = useInfiniteQuery({
    queryKey: adminKeys.conversations,
    queryFn: ({ pageParam }) => listAdminConversations({ cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.next ?? undefined,
  })
  const items = list.data?.pages.flatMap(page => page.items) ?? []
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Conversations</h1>
      {list.isError ? (
        <AdminError error={list.error} what="conversations" />
      ) : null}
      {list.isSuccess && items.length === 0 ? (
        <p>No conversations yet.</p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {items.map(item => (
          <li key={item.id} className="flex flex-col gap-1 rounded border p-3">
            <a
              className="font-medium underline"
              href={`/admin/conversations/${item.id}`}
            >
              {item.title ?? 'Untitled'}
            </a>
            <span className="text-muted-foreground text-xs">
              {item.userName ?? item.userEmail ?? item.userId}
              {item.userEmail !== null && item.userName !== null
                ? ` (${item.userEmail})`
                : ''}
              {' · '}
              {formatWhen(item.updatedAt)}
              {' · '}
              {formatUsd(item.cost)}
              {item.pendingCosts > 0
                ? ` (${String(item.pendingCosts)} pending)`
                : ''}
              {item.archived ? ' · archived' : ''}
            </span>
          </li>
        ))}
      </ul>
      {list.hasNextPage ? (
        <Button
          variant="outline"
          disabled={list.isFetchingNextPage}
          onClick={() => {
            void list.fetchNextPage()
          }}
        >
          Load more
        </Button>
      ) : null}
    </section>
  )
}
