import type { ChildProcess } from 'node:child_process'
import type { Readable } from 'node:stream'

export type Output = { text: () => string; lines: () => string[] }

export function collect(stream: Readable): Output {
  let text = ''
  stream.on('data', (chunk: Buffer) => {
    text += chunk.toString()
  })
  return {
    text: () => text,
    lines: () => text.split('\n').filter(line => line.trim() !== ''),
  }
}

export function waitForLine(
  child: ChildProcess,
  output: Output,
  match: (line: string) => boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const complete = output.text().split('\n').slice(0, -1)
      const found = complete.find(match)
      if (found === undefined) return
      cleanup()
      resolve(found)
    }
    const early = () => {
      cleanup()
      reject(new Error('child exited before the expected line'))
    }
    const cleanup = () => {
      child.stdout?.off('data', check)
      child.off('close', early)
    }
    child.stdout?.on('data', check)
    child.on('close', early)
    check()
  })
}

export function closed(
  child: ChildProcess,
  ms: number,
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`still running after ${String(ms)} ms`))
    }, ms)
    child.once('close', code => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}
