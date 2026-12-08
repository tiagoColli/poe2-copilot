import { hash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createPlaybackAgent,
  readSnapshotEntries,
  type SnapshotEntry,
} from '@poe2/core/http-snapshots'
import { SnapshotAgent, type Dispatcher } from 'undici'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { CapturedCall } from './fetch.ts'
import { FIXTURES, textTurn, toolTurn } from './recording.ts'

const DUMMY_KEY = 'replay-test-key'
const agents: Dispatcher[] = []
const dirs: string[] = []

beforeAll(() => {
  delete process.env.OPENROUTER_API_KEY
})

afterEach(async () => {
  await Promise.all(agents.splice(0).map(agent => agent.close()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true })))
})

async function playback(files: string[]): Promise<Dispatcher> {
  const agent = await createPlaybackAgent(await readSnapshotEntries(files))
  agents.push(agent)
  return agent
}

/** One snapshot holding both responses in order, keyed without the body. */
async function bodylessPlayback(files: string[]): Promise<Dispatcher> {
  const entries: SnapshotEntry[] = []
  for (const file of files) {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as {
      snapshot: SnapshotEntry
    }[]
    entries.push(...parsed.map(each => each.snapshot))
  }
  const [first] = entries
  if (first === undefined) throw new Error('no snapshot to replay')
  const { method, url, headers } = first.request
  const headerParts = Object.keys(headers)
    .sort()
    .flatMap(name => [name, String(headers[name])])
  const key = hash(
    'sha256',
    [method, url, ...headerParts, ''].join('|'),
    'base64url',
  )
  const snapshot = {
    ...first,
    responses: entries.flatMap(each => each.responses),
    callCount: 0,
  }
  const dir = await mkdtemp(join(tmpdir(), 'spike-replay-'))
  dirs.push(dir)
  const file = join(dir, 'snapshots.json')
  await writeFile(file, JSON.stringify([{ hash: key, snapshot }]))
  const agent = new SnapshotAgent({
    mode: 'playback',
    snapshotPath: file,
    matchHeaders: ['accept'],
    matchBody: false,
  })
  await agent.loadSnapshots()
  agents.push(agent)
  return agent
}

describe('replay', () => {
  it('replays the text answer with no key', async () => {
    expect(process.env.OPENROUTER_API_KEY).toBeUndefined()
    const calls: CapturedCall[] = []
    const turn = await textTurn({
      apiKey: DUMMY_KEY,
      dispatcher: await playback([FIXTURES.text]),
      calls,
    })
    expect(turn.steps).toBe(1)
    expect(turn.text).toMatch(/waystone/i)
    expect(calls).toHaveLength(1)
  })

  it('replays the tool-call turn through streamText with matching bodies (createPlaybackAgent)', async () => {
    const calls: CapturedCall[] = []
    const turn = await toolTurn({
      apiKey: DUMMY_KEY,
      dispatcher: await playback([FIXTURES.step1, FIXTURES.step2]),
      calls,
    })
    expect(turn.toolCalls).toEqual(['dummy_lookup_03'])
    expect(turn.steps).toBe(2)
    expect(turn.text).toContain('30')
    expect(calls).toHaveLength(2)
  })

  it('replays the tool-call turn with matchBody false and asserts 2 model calls', async () => {
    const calls: CapturedCall[] = []
    const turn = await toolTurn({
      apiKey: DUMMY_KEY,
      dispatcher: await bodylessPlayback([FIXTURES.step1, FIXTURES.step2]),
      calls,
    })
    expect(turn.toolCalls).toEqual(['dummy_lookup_03'])
    expect(turn.text).toContain('30')
    expect(calls).toHaveLength(2)
  })
})
