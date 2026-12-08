# Spike: the AI SDK on OpenRouter with our tools

Throwaway code. It proves whether `ai` with `@openrouter/ai-sdk-provider` can run the chat's tool loop over the registry handlers, and it is **never merged**.

## Run

Needs `OPENROUTER_API_KEY` in the repo-root `.env` and the local database up (`docker compose up -d --wait`). The spike runs no migration, seed or reset.

```sh
node spikes/ai-sdk-openrouter/src/run.ts preflight
node spikes/ai-sdk-openrouter/src/run.ts <experiment>
node spikes/ai-sdk-openrouter/src/run.ts all
```

Each live run writes its evidence to `out/` (git-ignored). The recorded streams in `fixtures/` replay without a key.

## Tests

```sh
pnpm exec vitest run --root spikes/ai-sdk-openrouter
pnpm exec tsc -p spikes/ai-sdk-openrouter --noEmit
```

The evidence tests read `out/`, or the folder in `SPIKE_OUT`.
