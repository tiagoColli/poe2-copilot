import { describe, expect, test } from 'vitest'
import { summarize, type SummaryPort } from './summarize.ts'
import type { SummaryMessage } from './transcript.ts'

const user = (text: string): SummaryMessage => ({
  role: 'user',
  parts: [{ type: 'text', text }],
})

function scripted(...answers: (string | Error)[]) {
  const requests: Parameters<SummaryPort>[0][] = []
  const port: SummaryPort = request => {
    requests.push(request)
    const next = answers[requests.length - 1]
    if (next === undefined) throw new Error('a call that was not scripted')
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
  }
  return { port, requests }
}

const clean = 'Goal: price a body armour.'

describe('summarize', () => {
  test('returns a clean first answer with the loaded skills footer', async () => {
    const { port, requests } = scripted(clean)
    const result = await summarize({
      kind: 'compaction',
      messages: [user('price my armour')],
      loadedSkills: ['economy'],
      port,
    })
    expect(result).toEqual({
      ok: true,
      text: `${clean}\n\nSkills loaded earlier (load them again if needed): economy`,
    })
    expect(requests).toHaveLength(1)
  })

  test('sends the system text and one user message', async () => {
    const { port, requests } = scripted(clean)
    await summarize({ kind: 'compaction', messages: [user('hi')], port })
    expect(requests[0]?.system).toContain('never write numbers')
    expect(requests[0]?.prompt).toContain('User: hi')
  })

  test('retries a digit answer once with the numbers named', async () => {
    const { port, requests } = scripted('divine is 82 chaos', clean)
    const result = await summarize({
      kind: 'compaction',
      messages: [user('hi')],
      port,
    })
    expect(result).toMatchObject({ ok: true })
    expect(requests).toHaveLength(2)
    expect(requests[1]?.prompt).toContain('82')
  })

  test('returns ok false after two bad answers and makes no third call', async () => {
    const { port, requests } = scripted('has 82', 'still 91')
    const result = await summarize({
      kind: 'compaction',
      messages: [user('hi')],
      port,
    })
    expect(result).toEqual({ ok: false, issues: ['digit'] })
    expect(requests).toHaveLength(2)
  })

  test('replaces a footer line the model wrote', async () => {
    const { port } = scripted(
      `${clean}\nSkills loaded earlier (load them again if needed): made-up`,
    )
    const result = await summarize({
      kind: 'compaction',
      messages: [user('hi')],
      loadedSkills: ['economy'],
      port,
    })
    expect(result).toEqual({
      ok: true,
      text: `${clean}\n\nSkills loaded earlier (load them again if needed): economy`,
    })
  })

  test('keeps the union of the previous footer and the skills passed in, sorted', async () => {
    const { port, requests } = scripted('Goal: carry on.')
    const result = await summarize({
      kind: 'compaction',
      messages: [user('hi')],
      previousSummary:
        'Earlier goal.\n\nSkills loaded earlier (load them again if needed): price-check, economy',
      loadedSkills: ['build-coach', 'economy'],
      port,
    })
    expect(result).toEqual({
      ok: true,
      text: 'Goal: carry on.\n\nSkills loaded earlier (load them again if needed): build-coach, economy, price-check',
    })
    expect(requests[0]?.prompt).toContain('Earlier goal.')
    expect(requests[0]?.prompt).not.toContain('Skills loaded earlier')
  })

  test('lets a number the user typed pass and a tool number fail', async () => {
    const typed = scripted('Budget 5 divines.')
    expect(
      await summarize({
        kind: 'compaction',
        messages: [user('budget 5 divines')],
        port: typed.port,
      }),
    ).toMatchObject({ ok: true })
    const other = scripted('Divine is 150 chaos.', 'Divine is 150 chaos.')
    expect(
      await summarize({
        kind: 'compaction',
        messages: [user('budget 5 divines')],
        port: other.port,
      }),
    ).toEqual({ ok: false, issues: ['digit'] })
  })

  test('lets a number of the previous summary pass', async () => {
    const { port } = scripted('Level 90 ranger.')
    const result = await summarize({
      kind: 'compaction',
      messages: [user('go on')],
      previousSummary: 'Level 90 ranger.',
      port,
    })
    expect(result).toMatchObject({ ok: true })
  })

  test('asks the conversation kind for a shorter text and adds no footer', async () => {
    const { port, requests } = scripted(clean)
    const result = await summarize({
      kind: 'conversation',
      messages: [user('hi')],
      loadedSkills: ['economy'],
      port,
    })
    expect(result).toEqual({ ok: true, text: clean })
    expect(requests[0]?.system).toContain('150 words')
  })

  test('rejects when the signal is already aborted, before any call', async () => {
    const { port, requests } = scripted(clean)
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(
      summarize({
        kind: 'compaction',
        messages: [user('hi')],
        port,
        signal: controller.signal,
      }),
    ).rejects.toThrow('stop')
    expect(requests).toHaveLength(0)
  })

  test('passes a port error through', async () => {
    const { port } = scripted(new Error('provider down'))
    await expect(
      summarize({ kind: 'compaction', messages: [user('hi')], port }),
    ).rejects.toThrow('provider down')
  })

  test('retries an empty answer once', async () => {
    const { port, requests } = scripted('  ', clean)
    const result = await summarize({
      kind: 'compaction',
      messages: [user('hi')],
      port,
    })
    expect(result).toMatchObject({ ok: true })
    expect(requests).toHaveLength(2)
  })

  test('treats an answer cut by the length limit as refused and asks again', async () => {
    const requests: Parameters<SummaryPort>[0][] = []
    const port: SummaryPort = request => {
      requests.push(request)
      return Promise.resolve(
        requests.length === 1
          ? { text: 'Goal: price a body arm', finishReason: 'length' }
          : { text: clean, finishReason: 'stop' },
      )
    }
    const result = await summarize({
      kind: 'conversation',
      messages: [user('hi')],
      port,
    })
    expect(result).toEqual({ ok: true, text: clean })
    expect(requests).toHaveLength(2)
    expect(requests[1]?.prompt).toContain('cut off')
  })

  test('stores nothing when every answer is cut', async () => {
    const port: SummaryPort = () =>
      Promise.resolve({ text: 'Goal: price', finishReason: 'length' })
    expect(
      await summarize({ kind: 'conversation', messages: [user('hi')], port }),
    ).toEqual({ ok: false, issues: ['truncated'] })
  })
})
