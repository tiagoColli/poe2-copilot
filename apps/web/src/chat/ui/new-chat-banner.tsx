import { Button } from '@/components/ui/button'

export function NewChatBanner({ onNewChat }: { onNewChat: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 border-t bg-muted px-4 py-2 text-sm">
      <span>This chat is getting long. A new chat answers better.</span>
      <Button size="sm" variant="outline" onClick={onNewChat}>
        New chat
      </Button>
    </div>
  )
}
