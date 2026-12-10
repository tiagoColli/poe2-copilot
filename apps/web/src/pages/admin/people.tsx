import { Dialog } from '@base-ui/react/dialog'
import type { AdminUser } from '@poe2/shapes'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  addAdminInvite,
  adminKeys,
  deleteAdminUser,
  listAdminInvites,
  listAdminUsers,
  removeAdminInvite,
  setAdminRole,
} from '@/api/admin'
import { ApiFailure } from '@/api/conversations'
import { Button } from '@/components/ui/button'
import { formatWhen } from './format'
import { AdminError } from './not-allowed'

const DELETE_ERRORS: Record<string, string> = {
  cannot_delete_self: 'You cannot delete yourself.',
  last_admin: 'The last admin cannot be deleted.',
  confirm_email_mismatch: 'That is not the email of this person.',
}

function deleteMessage(error: unknown): string {
  if (error instanceof ApiFailure && error.code !== undefined) {
    return DELETE_ERRORS[error.code] ?? 'Could not delete this person.'
  }
  return 'Could not delete this person.'
}

function DeleteDialog({ user }: { user: AdminUser }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const remove = useMutation({
    mutationFn: () => deleteAdminUser(user.id, typed),
    onSuccess: async () => {
      setOpen(false)
      await Promise.all([
        client.invalidateQueries({ queryKey: adminKeys.users }),
        client.invalidateQueries({ queryKey: adminKeys.invites }),
      ])
    },
  })
  return (
    <Dialog.Root
      open={open}
      onOpenChange={next => {
        setOpen(next)
        if (!next) {
          setTyped('')
          remove.reset()
        }
      }}
    >
      <Dialog.Trigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={`Delete ${user.email}`}
          />
        }
      >
        Delete
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-black/40" />
        <Dialog.Popup className="bg-background fixed top-1/2 left-1/2 flex w-[min(28rem,90vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border p-4">
          <Dialog.Title className="text-base font-semibold">
            Delete {user.email}?
          </Dialog.Title>
          <Dialog.Description className="text-sm">
            This removes their conversations, memory, reports and invite. It
            cannot be undone. Type their email to confirm.
          </Dialog.Description>
          <input
            aria-label="Type the email to confirm"
            className="rounded border p-2 text-sm"
            value={typed}
            onChange={event => {
              setTyped(event.target.value)
            }}
          />
          {remove.isError ? (
            <p role="alert" className="text-destructive text-sm">
              {deleteMessage(remove.error)}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Dialog.Close render={<Button variant="outline" />}>
              Cancel
            </Dialog.Close>
            <Button
              variant="destructive"
              disabled={
                remove.isPending ||
                typed.trim().toLowerCase() !== user.email.toLowerCase()
              }
              onClick={() => {
                remove.mutate()
              }}
            >
              Delete person
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** Who has an account, who is invited, roles, and deleting a person. */
export function PeoplePage() {
  const client = useQueryClient()
  const users = useQuery({ queryKey: adminKeys.users, queryFn: listAdminUsers })
  const invites = useQuery({
    queryKey: adminKeys.invites,
    queryFn: listAdminInvites,
  })
  const [email, setEmail] = useState('')
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: adminKeys.users }),
      client.invalidateQueries({ queryKey: adminKeys.invites }),
    ])
  const add = useMutation({
    mutationFn: () => addAdminInvite(email.trim()),
    onSuccess: async () => {
      setEmail('')
      await refresh()
    },
  })
  const removeInvite = useMutation({
    mutationFn: removeAdminInvite,
    onSuccess: refresh,
  })
  const role = useMutation({
    mutationFn: (vars: { id: string; role: 'admin' | 'member' }) =>
      setAdminRole(vars.id, vars.role),
    onSuccess: refresh,
  })
  const joined = new Set((users.data ?? []).map(user => user.email))
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">People</h1>
      {users.isError ? <AdminError error={users.error} what="people" /> : null}
      {role.isError ? (
        <p role="alert" className="text-destructive text-sm">
          Could not change that role.
        </p>
      ) : null}
      <ul className="flex flex-col gap-2" aria-label="People">
        {(users.data ?? []).map(user => (
          <li
            key={user.id}
            className="flex items-center justify-between gap-3 rounded border p-3"
          >
            <span className="flex flex-col">
              <span>{user.name}</span>
              <span className="text-muted-foreground text-xs">
                {user.email} · {user.role} · joined {formatWhen(user.createdAt)}
              </span>
            </span>
            <span className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={role.isPending}
                onClick={() => {
                  role.mutate({
                    id: user.id,
                    role: user.role === 'admin' ? 'member' : 'admin',
                  })
                }}
              >
                {user.role === 'admin' ? 'Make member' : 'Make admin'}
              </Button>
              <DeleteDialog user={user} />
            </span>
          </li>
        ))}
      </ul>
      <h2 className="text-lg font-semibold">Invites</h2>
      <form
        className="flex gap-2"
        onSubmit={event => {
          event.preventDefault()
          if (email.trim() !== '') add.mutate()
        }}
      >
        <input
          aria-label="Email to invite"
          className="flex-1 rounded border p-2 text-sm"
          type="email"
          value={email}
          onChange={event => {
            setEmail(event.target.value)
          }}
        />
        <Button type="submit" disabled={add.isPending}>
          Invite
        </Button>
      </form>
      {add.isError ? (
        <p role="alert" className="text-destructive text-sm">
          Could not add that invite.
        </p>
      ) : null}
      <ul className="flex flex-col gap-2" aria-label="Invites">
        {(invites.data ?? []).map(invite => (
          <li
            key={invite.id}
            className="flex items-center justify-between gap-3 rounded border p-3"
          >
            <span>
              {invite.email}{' '}
              <span className="text-muted-foreground text-xs">
                {joined.has(invite.email) ? 'joined' : 'pending'}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Remove invite ${invite.email}`}
              disabled={removeInvite.isPending}
              onClick={() => {
                removeInvite.mutate(invite.id)
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
