import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router'
import { adminKeys, readSessionRole } from './api/admin'
import {
  deleteConversation,
  listConversations,
  renameConversation,
} from './api/conversations'
import { conversationsKey } from './chat/use-conversation'
import { ConversationList } from './chat/ui/conversation-list'

/** The two-column frame: the conversation list and the open conversation. */
export function AppShell() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const { conversationId } = useParams({ strict: false })
  const list = useQuery({
    queryKey: conversationsKey,
    queryFn: listConversations,
  })
  const role = useQuery({ queryKey: adminKeys.role, queryFn: readSessionRole })
  const refresh = () => client.invalidateQueries({ queryKey: conversationsKey })
  const rename = useMutation({
    mutationFn: (vars: { id: string; title: string }) =>
      renameConversation(vars.id, vars.title),
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: (id: string) => deleteConversation(id),
    onSuccess: async (_none, id) => {
      await refresh()
      if (id === conversationId) await navigate({ to: '/' })
    },
  })

  return (
    <div className="grid h-screen min-w-[56rem] grid-cols-[18rem_minmax(32rem,1fr)]">
      <aside
        className="flex min-h-0 flex-col border-r"
        data-testid="list-column"
      >
        {list.isError ? (
          <p role="alert" className="p-4 text-sm">
            Could not load your conversations.
          </p>
        ) : (
          <ConversationList
            items={list.data ?? []}
            activeId={conversationId}
            hrefFor={id => `/c/${id}`}
            onOpen={id =>
              void navigate({
                to: '/c/$conversationId',
                params: { conversationId: id },
              })
            }
            onNewChat={() => void navigate({ to: '/' })}
            onRename={(id, title) => {
              rename.mutate({ id, title })
            }}
            onDelete={id => {
              remove.mutate(id)
            }}
          />
        )}
        {role.data === 'admin' ? (
          <Link
            to="/admin/conversations"
            className="border-t p-3 text-sm underline"
          >
            Admin
          </Link>
        ) : null}
      </aside>
      <main
        className="flex min-h-0 min-w-0 flex-col"
        data-testid="conversation-column"
      >
        <Outlet />
      </main>
    </div>
  )
}
