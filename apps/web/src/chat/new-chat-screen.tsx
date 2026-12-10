import { useState } from 'react'
import { Composer } from './ui/composer'

/** An empty chat: the conversation is created by the first send. */
export function NewChatScreen({
  onFirstMessage,
}: {
  onFirstMessage: (text: string) => Promise<void>
}) {
  const [error, setError] = useState(false)
  const [restore, setRestore] = useState<{ text: string } | undefined>()
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end">
      <div className="flex flex-1 items-center justify-center p-8 text-muted-foreground">
        What do you want to know?
      </div>
      {error && (
        <p role="alert" className="px-4 text-sm text-destructive">
          Could not start the conversation.
        </p>
      )}
      <div className="border-t p-4">
        <Composer
          streaming={false}
          restore={restore}
          onStop={() => undefined}
          onSend={text => {
            setError(false)
            onFirstMessage(text).catch(() => {
              setError(true)
              setRestore({ text })
            })
          }}
        />
      </div>
    </div>
  )
}
