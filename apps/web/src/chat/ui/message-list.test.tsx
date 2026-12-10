import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { MessageList } from './message-list'

function geometry(el: HTMLElement, scrollHeight: number) {
  Object.defineProperty(el, 'scrollHeight', {
    value: scrollHeight,
    configurable: true,
  })
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true })
}

describe('MessageList', () => {
  test('follows new content, and lets go when the reader scrolls away', () => {
    const { rerender } = render(<MessageList followKey={1}>a</MessageList>)
    const box = screen.getByTestId('message-list')
    geometry(box, 1000)
    rerender(<MessageList followKey={2}>a</MessageList>)
    expect(box.scrollTop).toBe(1000)

    box.scrollTop = 100
    fireEvent.scroll(box)
    geometry(box, 2000)
    rerender(<MessageList followKey={3}>a</MessageList>)
    expect(box.scrollTop).toBe(100)

    box.scrollTop = 1900
    fireEvent.scroll(box)
    rerender(<MessageList followKey={4}>a</MessageList>)
    expect(box.scrollTop).toBe(2000)
  })
})
