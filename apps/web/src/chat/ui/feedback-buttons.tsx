import { Dialog } from '@base-ui/react/dialog'
import { REPORT_COMMENT_MAX_CHARS } from '@poe2/shapes'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'

export type FeedbackButtonsProps = {
  rating: 'up' | 'down' | undefined
  reported: boolean
  rateFailed: boolean
  /** Called with the new rating, or `undefined` to remove it. */
  onRate: (next: 'up' | 'down' | undefined) => void
  /** Sends the report; a rejection keeps the dialog open and says so. */
  onSendReport: (comment: string) => Promise<void>
}

/** Thumbs up and down and a report button under a finished answer. */
export function FeedbackButtons({
  rating,
  reported,
  rateFailed,
  onRate,
  onSendReport,
}: FeedbackButtonsProps) {
  return (
    <div
      className="flex items-center gap-1"
      role="group"
      aria-label="Rate this answer"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Good answer"
        aria-pressed={rating === 'up'}
        onClick={() => {
          onRate(rating === 'up' ? undefined : 'up')
        }}
      >
        <ThumbsUp />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Bad answer"
        aria-pressed={rating === 'down'}
        onClick={() => {
          onRate(rating === 'down' ? undefined : 'down')
        }}
      >
        <ThumbsDown />
      </Button>
      {rateFailed ? (
        <span role="alert" className="text-destructive text-xs">
          Could not save your rating.
        </span>
      ) : null}
      {reported ? (
        <Button variant="ghost" size="sm" disabled>
          Reported
        </Button>
      ) : (
        <ReportDialog onSend={onSendReport} />
      )}
    </div>
  )
}

function ReportDialog({
  onSend,
}: {
  onSend: (comment: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [comment, setComment] = useState('')
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  const send = async () => {
    setPending(true)
    setFailed(false)
    try {
      await onSend(comment)
      setOpen(false)
      setComment('')
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={next => {
        setOpen(next)
        if (!next) setFailed(false)
      }}
    >
      <Dialog.Trigger render={<Button variant="ghost" size="sm" />}>
        Report
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-black/40" />
        <Dialog.Popup className="bg-background fixed top-1/2 left-1/2 flex w-[min(28rem,90vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border p-4">
          <Dialog.Title className="text-base font-semibold">
            Report this answer
          </Dialog.Title>
          <Dialog.Description className="text-sm">
            A copy of this answer and the conversation up to it is kept for the
            developers, for longer than the usual 30 days, even if you delete
            the conversation.
          </Dialog.Description>
          <label className="flex flex-col gap-1 text-sm">
            What went wrong? (optional)
            <textarea
              className="min-h-24 rounded border p-2"
              value={comment}
              maxLength={REPORT_COMMENT_MAX_CHARS}
              onChange={event => {
                setComment(event.target.value)
              }}
            />
          </label>
          <span className="text-muted-foreground text-xs">
            {comment.length}/{REPORT_COMMENT_MAX_CHARS}
          </span>
          {failed ? (
            <p role="alert" className="text-destructive text-sm">
              Could not send the report. Try again.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Dialog.Close render={<Button variant="outline" />}>
              Cancel
            </Dialog.Close>
            <Button
              disabled={pending}
              onClick={() => {
                void send()
              }}
            >
              Send report
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
