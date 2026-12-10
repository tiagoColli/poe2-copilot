/** Refuses a run that must never happen: in CI, or without a key. The message names the key, never its value. */
export function assertCanRun(env: Record<string, string | undefined>): void {
  if (env['CI'] !== undefined && env['CI'] !== '' && env['CI'] !== 'false') {
    throw new Error('The evals run on demand, never in CI (CI is set).')
  }
  const key = env['OPENROUTER_API_KEY']
  if (key === undefined || key === '') {
    throw new Error('The evals need OPENROUTER_API_KEY to call the real model.')
  }
}
