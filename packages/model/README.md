# @poe2/model

Every model call in the repo goes through this package, streamed or not. It
sets the model (per purpose), the thinking effort, a maximum output size, the
conversation as the OpenRouter session and an opaque user id, and never a
fallback model. Each call writes `model_calls` rows through a recorder the
caller passes.

## The one-call rule

Only `packages/model/src/**` may import `generateText`, `streamText` and the
other model-calling exports of `ai` (the list is `src/banned.ts`), or
`@openrouter/ai-sdk-provider`. Lint rejects them everywhere else, an inline
`eslint-disable` does not lift it, and `apps/server/src/model-lint.test.ts`
scans the real tree. Types from `ai` and `MockLanguageModelV4` from `ai/test`
are fine.

## Use

```ts
import { createModelClient } from '@poe2/model'

const client = createModelClient({ config, logger, sources })

// A raw call must say where it is recorded:
const result = client.stream({
  purpose: 'chat', // chat | title | summary | memory
  record, // a ModelCallRecorder: open(row), update(id, patch)
  scope: { userId, conversationId, messageId },
  messages,
  tools,
})

// A bound client presets the recorder and scope (jobs get one as `ctx.model`):
const bound = client.bind({ record, scope: { userId } })
await bound.generate({ purpose: 'summary', prompt })
```

- The call takes the SDK's options (prompt or messages, tools, `stopWhen`,
  `prepareStep`, `abortSignal`, `timeout`, `output`, ...) except `model`,
  `providerOptions` and `maxRetries`, which are this package's. `model` is a
  string from config that replaces the purpose's default.
- `maxOutputTokens` may lower `MODEL_MAX_OUTPUT_TOKENS`, never raise it.
- `guardModel` is a middleware wrapped outside the recorder (a call limit): an
  attempt it refuses writes no row.
- One row per provider attempt, so a retried attempt leaves its own `error`
  row. The row opens before the provider is called, gets its generation id from
  the first stream chunk, and closes with tokens, cost, provider and the finish
  reason, or as `aborted` (the stream was cancelled) or `error`.
- Without `OPENROUTER_API_KEY` every call throws `ModelUnavailableError`
  (`stream` synchronously, `generate` as a rejection) and writes no row.
- A failed call throws a `ModelCallError` (status, retryable, the provider's
  message); it never carries the request.
- `lookupGeneration(id)` reads OpenRouter's stored record (cost, tokens,
  provider) a few seconds after the call, through the `openrouter` source
  adapter. A 404 is `{ found: false }`.
- Tests build the client with `languageModel: () => new MockLanguageModelV4(...)`
  or `transport: fakeFetch`.

## Memory

Importing this package loads the AI SDK and the provider. Measured with
`process.memoryUsage().rss` in a fresh process, before and after
`await import('@poe2/model')`:

| Where                              | Node    | Before       | After        | Date       |
| ---------------------------------- | ------- | ------------ | ------------ | ---------- |
| Windows dev machine                | 26.14.0 | 47.5 MB      | 92.1 MB      | 2026-12-09 |
| Fly worker (`poe2-copilot-worker`) | 26      | not measured | not measured | pending    |

The worker has 256 MB, so it imports this package lazily and only when
`OPENROUTER_API_KEY` is set. Measure again on the worker once the key is set,
and after the summary and memory jobs land.
