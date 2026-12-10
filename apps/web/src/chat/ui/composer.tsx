import {
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'
import { Button } from '@/components/ui/button'

const ITEM_ANCHOR = /^(Item Class|Rarity):/m

/** The newlines to add so a blank line follows `text`. */
function blankLineAfter(text: string): string {
  const trailing = /\n*$/.exec(text.replace(/\r/g, ''))?.[0].length ?? 0
  return '\n'.repeat(Math.max(0, 2 - trailing))
}

export function Composer({
  onSend,
  onStop,
  streaming,
  restore,
}: {
  onSend: (text: string) => void
  onStop: () => void
  streaming: boolean
  /** Text to put back in the box, for example after a refused send. */
  restore?: { text: string } | undefined
}) {
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)

  const [seen, setSeen] = useState(restore)
  if (restore !== seen) {
    setSeen(restore)
    if (restore && text === '') setText(restore.text)
  }

  function submit() {
    if (streaming || text.trim() === '') return
    onSend(text)
    setText('')
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return
    event.preventDefault()
    submit()
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = event.clipboardData.getData('text')
    if (!ITEM_ANCHOR.test(pasted)) return
    event.preventDefault()
    const target = event.currentTarget
    const { selectionStart, selectionEnd } = target
    const inserted = pasted + blankLineAfter(pasted)
    setText(
      current =>
        current.slice(0, selectionStart) +
        inserted +
        current.slice(selectionEnd),
    )
    const caret = selectionStart + inserted.length
    requestAnimationFrame(() => {
      box.current?.setSelectionRange(caret, caret)
    })
  }

  return (
    <form
      className="flex items-end gap-2"
      onSubmit={event => {
        event.preventDefault()
        submit()
      }}
    >
      <textarea
        ref={box}
        aria-label="Message"
        className="min-h-12 flex-1 resize-none rounded-md border p-2"
        value={text}
        onChange={event => {
          setText(event.target.value)
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      {streaming ? (
        <Button type="button" variant="outline" onClick={onStop}>
          Stop
        </Button>
      ) : (
        <Button type="submit" disabled={text.trim() === ''}>
          Send
        </Button>
      )}
    </form>
  )
}
