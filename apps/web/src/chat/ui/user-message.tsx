import type { UIMessage } from 'ai'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { textOfParts } from '../message-text'
import { MessageParts } from './message-parts'

export function UserMessage({
  message,
  onEdit,
}: {
  message: UIMessage
  /** Present on the last user message only. */
  onEdit?: ((text: string) => void) | undefined
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  if (editing) {
    return (
      <article className="flex flex-col gap-2 self-end" data-role="user">
        <textarea
          aria-label="Edit message"
          className="min-h-24 w-full rounded-md border p-2"
          value={draft}
          onChange={event => {
            setDraft(event.target.value)
          }}
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditing(false)
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={draft.trim() === ''}
            onClick={() => {
              setEditing(false)
              onEdit?.(draft)
            }}
          >
            Save
          </Button>
        </div>
      </article>
    )
  }
  return (
    <article
      className="flex max-w-[80%] flex-col gap-2 self-end rounded-lg bg-muted px-3 py-2"
      data-role="user"
      aria-label="Your message"
    >
      <MessageParts message={message} markdown={false} />
      {onEdit && (
        <Button
          variant="ghost"
          size="xs"
          className="self-end"
          onClick={() => {
            setDraft(textOfParts(message.parts))
            setEditing(true)
          }}
        >
          Edit
        </Button>
      )}
    </article>
  )
}
