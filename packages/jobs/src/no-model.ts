import type { Bound } from '@poe2/model'

/**
 * The `ctx.model` of a process with no model client. A job that calls it fails
 * with a message that names the missing key. It never imports `@poe2/model`
 * as a value, so a worker without the key does not load the AI SDK.
 */
const MESSAGE = 'Model calls need OPENROUTER_API_KEY, and it is not set'

/** Named like the model package's error, so a job can tell "no key" from a failed call without importing it. */
class NoModelKeyError extends Error {
  override name = 'ModelUnavailableError'
  constructor() {
    super(MESSAGE)
  }
}

export const unavailableModel: Bound = {
  stream: () => {
    throw new NoModelKeyError()
  },
  generate: () => Promise.reject(new NoModelKeyError()),
  lookupGeneration: () => Promise.reject(new NoModelKeyError()),
}
