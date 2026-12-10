import type { ConversationItem } from '@poe2/shapes'
import { useState } from 'react'
import { Button } from '@/components/ui/button'

const UNTITLED = 'New chat'

function Row({
  item,
  active,
  href,
  onOpen,
  onRename,
  onDelete,
}: {
  item: ConversationItem
  active: boolean
  href: string
  onOpen: () => void
  onRename: (title: string) => void
  onDelete: () => void
}) {
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view')
  const [draft, setDraft] = useState('')

  if (mode === 'rename') {
    return (
      <li>
        <input
          autoFocus
          aria-label="Conversation title"
          className="w-full rounded-md border px-2 py-1 text-sm"
          value={draft}
          onChange={event => {
            setDraft(event.target.value)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') setMode('view')
            if (event.key === 'Enter') {
              const title = draft.trim()
              if (title === '') return
              setMode('view')
              onRename(title)
            }
          }}
        />
      </li>
    )
  }

  if (mode === 'delete') {
    return (
      <li className="flex flex-col gap-1 rounded-md border p-2 text-sm">
        <span>Delete this conversation?</span>
        <span className="flex gap-2">
          <Button
            size="xs"
            variant="destructive"
            onClick={() => {
              setMode('view')
              onDelete()
            }}
          >
            Delete
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setMode('view')
            }}
          >
            Cancel
          </Button>
        </span>
      </li>
    )
  }

  return (
    <li
      className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1 text-sm ${active ? 'bg-muted' : ''}`}
    >
      <a
        href={href}
        className="min-w-0 flex-1 truncate"
        aria-current={active ? 'page' : undefined}
        onClick={event => {
          event.preventDefault()
          onOpen()
        }}
      >
        {item.title ?? UNTITLED}
      </a>
      <span className="flex gap-1">
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Rename ${item.title ?? UNTITLED}`}
          onClick={() => {
            setDraft(item.title ?? '')
            setMode('rename')
          }}
        >
          Rename
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Delete ${item.title ?? UNTITLED}`}
          onClick={() => {
            setMode('delete')
          }}
        >
          Delete
        </Button>
      </span>
    </li>
  )
}

export function ConversationList({
  items,
  activeId,
  hrefFor,
  onOpen,
  onNewChat,
  onRename,
  onDelete,
}: {
  items: readonly ConversationItem[]
  activeId: string | undefined
  hrefFor: (id: string) => string
  onOpen: (id: string) => void
  onNewChat: () => void
  onRename: (id: string, title: string) => void
  onDelete: (id: string) => void
}) {
  return (
    <nav className="flex min-h-0 flex-col gap-2 p-2" aria-label="Conversations">
      <Button onClick={onNewChat}>New chat</Button>
      {items.length === 0 ? (
        <p className="p-2 text-sm text-muted-foreground">
          No conversations yet. Start a new chat.
        </p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
          {items.map(item => (
            <Row
              key={item.id}
              item={item}
              active={item.id === activeId}
              href={hrefFor(item.id)}
              onOpen={() => {
                onOpen(item.id)
              }}
              onRename={title => {
                onRename(item.id, title)
              }}
              onDelete={() => {
                onDelete(item.id)
              }}
            />
          ))}
        </ul>
      )}
    </nav>
  )
}
