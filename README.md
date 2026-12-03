# PoE2 Copilot

A personal Path of Exile 2 assistant: economy trends, price checks from pasted
item text, a build coach and a knowledge base.

## Prerequisites

**Node 26** through [fnm](https://github.com/Schniz/fnm), which reads `.nvmrc`
on macOS and Windows.

- macOS: `brew install fnm`, then add `eval "$(fnm env --use-on-cd)"` to `~/.zshrc`.
- Windows: `winget install Schniz.fnm`, then add
  `fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression`
  to your PowerShell profile.

Then, from the repo root:

```
fnm install
fnm use
```

**pnpm** 11 or newer installed globally (`npm install -g pnpm`). It switches
itself to the version pinned in `package.json` (`packageManager`), so no
corepack is needed.

## Install

```
pnpm install
```

Install fails on Node older than 26 on purpose (`engineStrict` in
`pnpm-workspace.yaml`).

## Commands

| Command          | What it does                |
| ---------------- | --------------------------- |
| `pnpm lint`      | ESLint, then Prettier check |
| `pnpm typecheck` | `tsc -b` over every package |
| `pnpm test`      | Vitest across every package |
| `pnpm format`    | Prettier write              |

## Layout

| Path            | What                            |
| --------------- | ------------------------------- |
| `packages/core` | `@poe2/core`, shared code       |
| `apps/server`   | `@poe2/server`, the tool server |

## Contributing

`main` is protected. Work on a branch named `{type}/{ticket-id}/{short-description}`
and open a pull request. CI (`pnpm lint`, `typecheck`, `test`) must pass on
Ubuntu and Windows, every review thread must be resolved, and Claude reviews
each pull request automatically.
