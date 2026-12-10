import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { loadConfig } from '@poe2/core'
import { parse } from 'yaml'

const root = join(import.meta.dirname, '..', '..')

type Table = { name: string; values: Record<string, string> }

/** The tables of a flat Fly config, in order; enough for these checks. */
function tables(file: string): Table[] {
  const found: Table[] = [{ name: '', values: {} }]
  for (const raw of readFileSync(join(root, file), 'utf8').split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line)
    if (header?.[1] !== undefined) {
      found.push({ name: header[1], values: {} })
      continue
    }
    const pair = /^([\w.]+)\s*=\s*(.+)$/.exec(line)
    const table = found.at(-1)
    if (pair?.[1] !== undefined && pair[2] !== undefined && table) {
      table.values[pair[1]] = pair[2].replace(/^'(.*)'$/, '$1')
    }
  }
  return found
}

function table(file: string, name: string): Table[] {
  return tables(file).filter(found => found.name === name)
}

describe.each(['fly.toml', 'fly.server.toml', 'fly.chat.toml'])('%s', file => {
  test('sets HOSTED to true', () => {
    expect(table(file, 'env').map(env => env.values.HOSTED)).toEqual(['true'])
  })
})

describe('fly.toml (worker)', () => {
  test('never runs refresh-reference, patch-notes, trade2-reference, refresh-tree or patch-notes-paste, scheduled or sent: its disk cannot hold the raw store', () => {
    const [env] = table('fly.toml', 'env')
    expect(env?.values.JOBS_DISABLED).toBe(
      'refresh-reference,patch-notes,trade2-reference,refresh-tree,patch-notes-paste',
    )
    expect(env?.values.JOBS_DISABLED_SCHEDULES).toBeUndefined()
  })

  test('opens no port', () => {
    const names = tables('fly.toml').map(found => found.name)
    expect(names).not.toContain('services')
    expect(names).not.toContain('http_service')
  })

  test('migrates the database before a new version starts', () => {
    const migrateCli = 'packages/db/src/migrate-cli.ts'
    const [deploy] = table('fly.toml', 'deploy')
    expect(deploy?.values.release_command).toBe(`node ${migrateCli}`)
    expect(existsSync(join(root, migrateCli))).toBe(true)
  })
})

describe('fly.chat.toml (chat)', () => {
  const file = 'fly.chat.toml'
  const [top] = table(file, '')
  const [env] = table(file, 'env')
  const [service] = table(file, 'services')

  test('is the chat app', () => {
    expect(top?.values.app).toBe('poe2-copilot-chat')
  })

  test('runs the chat entry point on one always-on 512 MB machine in gru', () => {
    expect(top?.values.primary_region).toBe('gru')
    const cmd = /'([^']+\.ts)']$/.exec(
      table(file, 'experimental')[0]?.values.cmd ?? '',
    )?.[1]
    expect(cmd).toBe('apps/server/src/chat-main.ts')
    expect(existsSync(join(root, cmd ?? 'missing'))).toBe(true)
    expect(service?.values.auto_stop_machines).toBe('off')
    expect(service?.values.min_machines_running).toBe('1')
    expect(table(file, 'vm').map(vm => vm.values.memory)).toEqual(['512mb'])
  })

  test('forwards to the CHAT_PORT the server listens on', () => {
    expect(table(file, 'services')).toHaveLength(1)
    expect(service?.values.internal_port).toBe(env?.values.CHAT_PORT)
  })

  test('is HTTPS only', () => {
    expect(table(file, 'http_service')).toEqual([])
    expect(table(file, 'services.ports').map(port => port.values)).toEqual([
      { port: '443', handlers: "['tls', 'http']" },
    ])
  })

  test('uses the rolling strategy and leaves migrations to the worker', () => {
    const [deploy] = table(file, 'deploy')
    expect(deploy?.values.strategy).toBe('rolling')
    expect(deploy?.values.release_command).toBeUndefined()
  })

  test('checks /api/health over HTTP', () => {
    const checks = table(file, 'services.http_checks')
    expect(checks).toHaveLength(1)
    expect(checks[0]?.values.method).toBe('GET')
    expect(checks[0]?.values.path).toBe('/api/health')
  })

  test('waits above the turn limit and at most 300 s', () => {
    const seconds = Number.parseInt(top?.values.kill_timeout ?? '', 10)
    expect(seconds).toBeGreaterThan(120)
    expect(seconds).toBeLessThanOrEqual(300)
    expect(env?.values.CHAT_TURN_TIMEOUT_MS).toBeUndefined()
  })

  test('the default turn limit plus the 5 s a stop waits for its final save is below the kill_timeout', () => {
    const killMs = Number.parseInt(top?.values.kill_timeout ?? '', 10) * 1000
    const turnMs = loadConfig({ HTTP_CONTACT: 'a@b.co' }).CHAT_TURN_TIMEOUT_MS
    expect(turnMs + 5000).toBeLessThan(killMs)
  })

  test('the default CHAT_TURN_TIMEOUT_MS is below the kill_timeout of fly.chat.toml', () => {
    const killMs = Number.parseInt(top?.values.kill_timeout ?? '', 10) * 1000
    const turnMs = loadConfig({ HTTP_CONTACT: 'a@b.co' }).CHAT_TURN_TIMEOUT_MS
    expect(turnMs).toBeLessThan(killMs)
  })
})

describe('deploy workflow', () => {
  type Step = {
    uses?: string
    run?: string
    if?: string
    'continue-on-error'?: unknown
    with?: Record<string, unknown>
    env?: Record<string, string>
  }
  type Job = {
    if?: string
    environment?: string
    'timeout-minutes'?: number
    steps: Step[]
  }
  type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> }
  const workflow = parse(
    readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8'),
  ) as Workflow
  const jobs = Object.values(workflow.jobs)
  const steps = workflow.jobs.deploy?.steps ?? []

  test('runs only by hand', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
  })

  test('has one job, in the production environment, with a time limit', () => {
    expect(Object.keys(workflow.jobs)).toEqual(['deploy'])
    expect(workflow.jobs.deploy?.environment).toBe('production')
    expect(workflow.jobs.deploy?.['timeout-minutes']).toBeGreaterThan(0)
  })

  test('a job on another branch fails in the gate instead of being skipped', () => {
    expect(jobs.map(job => job.if)).toEqual([undefined])
  })

  test('runs the gate before it deploys the worker, then the server, then the chat', () => {
    const order = steps
      .map(step => step.run ?? '')
      .flatMap(run =>
        run === 'node scripts/deploy-gate.ts'
          ? ['gate']
          : (/flyctl deploy --config (\S+)/.exec(run)?.slice(1) ?? []),
      )
    expect(order).toEqual([
      'gate',
      'fly.toml',
      'fly.server.toml',
      'fly.chat.toml',
    ])
  })

  test('the chat deploys as one machine: the turn registry lives in one process', () => {
    const chat = steps.find(step => step.run?.includes('fly.chat.toml'))
    expect(chat?.run).toContain('--ha=false')
  })

  test('a failed step stops every later step', () => {
    for (const step of steps) {
      expect(step.if).toBeUndefined()
      expect(step['continue-on-error']).toBeUndefined()
    }
  })

  test('pins every action by commit and keeps no git credential', () => {
    const uses = steps.flatMap(step => step.uses ?? [])
    expect(uses.length).toBeGreaterThan(0)
    for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/)
    const checkout = steps.find(step =>
      step.uses?.startsWith('actions/checkout'),
    )
    expect(checkout?.with?.['persist-credentials']).toBe(false)
  })

  test('no run step interpolates an expression', () => {
    for (const step of steps) expect(step.run ?? '').not.toContain('${{')
  })

  test('each app deploys with its own token', () => {
    const tokens = steps
      .filter(step => step.run?.startsWith('flyctl deploy'))
      .map(step => step.env?.FLY_API_TOKEN)
    expect(tokens).toEqual([
      '${{ secrets.FLY_API_TOKEN_WORKER }}',
      '${{ secrets.FLY_API_TOKEN_SERVER }}',
      '${{ secrets.FLY_API_TOKEN_CHAT }}',
    ])
  })
})

describe('fly.server.toml (server)', () => {
  test('the service forwards to the HTTP_PORT the server listens on', () => {
    const [env] = table('fly.server.toml', 'env')
    const services = table('fly.server.toml', 'services')
    expect(services).toHaveLength(1)
    expect(services[0]?.values.internal_port).toBe(env?.values.HTTP_PORT)
  })

  test('exposes only port 443, with TLS', () => {
    const ports = table('fly.server.toml', 'services.ports')
    expect(ports.map(port => port.values)).toEqual([
      { port: '443', handlers: "['tls', 'http']" },
    ])
  })

  test('leaves migrations to the worker', () => {
    expect(table('fly.server.toml', 'deploy')).toEqual([])
  })
})
