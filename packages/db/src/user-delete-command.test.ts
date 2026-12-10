import { describe, expect, test, vi } from 'vitest'
import { LastAdminDeleteError } from './chat/errors.ts'
import { deleteUserCommand } from './user-delete-command.ts'

function setup(options: { found?: boolean; fail?: Error } = {}) {
  const system = {
    userByEmail: vi.fn(() =>
      Promise.resolve(
        options.found === false
          ? undefined
          : { id: 'u1', email: 'a@example.com', role: 'member' },
      ),
    ),
    previewUserDeletion: vi.fn(() =>
      Promise.resolve({
        email: 'a@example.com',
        role: 'member',
        counts: { 'conversations.user_id': 2 },
      }),
    ),
    deleteUser: vi.fn(() =>
      options.fail === undefined
        ? Promise.resolve({
            userId: 'u1',
            role: 'member',
            counts: { 'conversations.user_id': 2 },
            invite: true,
          })
        : Promise.reject(options.fail),
    ),
  }
  const out: string[] = []
  const err: string[] = []
  const run = (argv: string[]) =>
    deleteUserCommand({
      argv,
      system,
      stdout: m => out.push(m),
      stderr: m => err.push(m),
    })
  return { system, out, err, run }
}

describe('user:delete', () => {
  test('without --yes it previews and deletes nothing', async () => {
    const { system, out, run } = setup()
    expect(await run(['a@example.com'])).toBe(0)
    expect(system.deleteUser).not.toHaveBeenCalled()
    expect(out.join()).toContain('--yes')
  })

  test('with --yes it deletes', async () => {
    const { system, run } = setup()
    expect(await run(['a@example.com', '--yes'])).toBe(0)
    expect(system.deleteUser).toHaveBeenCalledWith('u1')
  })

  test('an unknown email is refused', async () => {
    const { system, err, run } = setup({ found: false })
    expect(await run(['x@example.com', '--yes'])).toBe(1)
    expect(system.deleteUser).not.toHaveBeenCalled()
    expect(err.join()).toContain('no user')
  })

  test('the last admin refusal exits 1 with its message', async () => {
    const { err, run } = setup({ fail: new LastAdminDeleteError() })
    expect(await run(['a@example.com', '--yes'])).toBe(1)
    expect(err.join()).toContain('last admin')
  })

  test('no email prints the usage', async () => {
    const { err, run } = setup()
    expect(await run([])).toBe(1)
    expect(err.join()).toContain('usage')
  })
})
