import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Composer } from './composer'

function setup() {
  const onSend = vi.fn()
  render(
    <Composer streaming={false} onSend={onSend} onStop={() => undefined} />,
  )
  return {
    onSend,
    box: screen.getByLabelText<HTMLTextAreaElement>('Message'),
  }
}

function paste(box: HTMLElement, text: string) {
  fireEvent.paste(box, { clipboardData: { getData: () => text } })
}

describe('Composer', () => {
  test('Enter sends and clears the box', async () => {
    const { onSend, box } = setup()
    await userEvent.type(box, 'hello{Enter}')
    expect(onSend).toHaveBeenCalledWith('hello')
    expect(box).toHaveValue('')
  })

  test('Shift+Enter adds a newline and sends nothing', async () => {
    const { onSend, box } = setup()
    await userEvent.type(box, 'a{Shift>}{Enter}{/Shift}b')
    expect(onSend).not.toHaveBeenCalled()
    expect(box).toHaveValue('a\nb')
  })

  test('does not send while an IME is composing', () => {
    const { onSend, box } = setup()
    fireEvent.change(box, { target: { value: 'ni' } })
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    expect(onSend).not.toHaveBeenCalled()
  })

  test('does not send blank text', async () => {
    const { onSend, box } = setup()
    await userEvent.type(box, '   {Enter}')
    expect(onSend).not.toHaveBeenCalled()
  })

  test('a pasted item is followed by a blank line, ordinary text is not', () => {
    const { box } = setup()
    paste(box, 'Item Class: Boots\nRarity: Rare\nBramble')
    expect(box.value).toBe('Item Class: Boots\nRarity: Rare\nBramble\n\n')
    fireEvent.change(box, { target: { value: '' } })
    paste(box, 'Rarity: Rare\nx\n')
    expect(box.value).toBe('Rarity: Rare\nx\n\n')
    fireEvent.change(box, { target: { value: '' } })
    paste(box, 'Rarity: Rare\nx\n\n')
    expect(box.value).toBe('Rarity: Rare\nx\n\n')
  })

  test('pasting ordinary text is left to the browser', () => {
    const { box } = setup()
    const notPrevented = fireEvent.paste(box, {
      clipboardData: { getData: () => 'what is the rarity: of this' },
    })
    expect(notPrevented).toBe(true)
  })

  test('shows Stop while streaming and Send is gone', async () => {
    const onStop = vi.fn()
    render(<Composer streaming onSend={() => undefined} onStop={onStop} />)
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onStop).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  })
})
