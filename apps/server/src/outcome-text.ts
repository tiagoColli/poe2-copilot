import type { Outcome } from './run-tool.ts'

/** What the caller is told when a tool call did not succeed; MCP and the chat say the same. */
export function failureText(outcome: Exclude<Outcome, { kind: 'ok' }>): string {
  switch (outcome.kind) {
    case 'invalid_input': {
      const issues = outcome.issues.map(
        issue =>
          `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`,
      )
      return `Invalid input: ${issues.join('; ')}`
    }
    case 'unknown_tool':
      return 'Unknown tool'
    case 'tool_error':
      return outcome.message
    case 'failed':
      return `Tool failed (requestId ${outcome.requestId})`
  }
}
