/** How often a conversation whose last answer is still being written is read again. */
export const POLL_MS = 2000

/** After this long of polling the screen stops and says so. */
export const POLL_MAX_MS = 10 * 60 * 1000

// Both thresholds await the front-end grooming. The server compacts at 20
// turns or 40,000 tokens, so a suggestion at 20 would coincide with it.
/** A chat idle this long suggests a new one. */
export const NEW_CHAT_IDLE_MS = 24 * 60 * 60 * 1000

/** A chat with this many user turns suggests a new one. */
export const NEW_CHAT_USER_TURNS = 30
