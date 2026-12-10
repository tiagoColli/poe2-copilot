import { SafeMarkdown } from '../../markdown/safe-markdown'
import { Button } from '@/components/ui/button'

export function ArchivedNotice({
  summary,
  onNewChat,
}: {
  summary: string | null
  onNewChat: () => void
}) {
  return (
    <section
      className="flex flex-col gap-3 border-t p-4"
      aria-label="Archived conversation"
    >
      <p className="font-medium">
        This conversation is archived and cannot be continued.
      </p>
      {summary !== null && <SafeMarkdown>{summary}</SafeMarkdown>}
      <Button className="self-start" onClick={onNewChat}>
        Start a new chat
      </Button>
    </section>
  )
}
