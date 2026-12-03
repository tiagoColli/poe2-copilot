import { Writable } from 'node:stream'

export type Capture = {
  stream: Writable
  text: () => string
  lines: () => Record<string, unknown>[]
}

export function capture(): Capture {
  const chunks: string[] = []
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(chunk.toString())
      callback()
    },
  })
  const text = () => chunks.join('')
  const lines = () =>
    text()
      .split('\n')
      .filter(line => line !== '')
      .map(line => JSON.parse(line) as Record<string, unknown>)
  return { stream, text, lines }
}
