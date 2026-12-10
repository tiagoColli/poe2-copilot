import type { Config, Logger } from '@poe2/core'
import { findLeagueState, type Db } from '@poe2/db'
import { dataForSession, type SessionData } from '@poe2/db/chat'
import type { ModelClient } from '@poe2/model'
import type { Registry, SkillCatalog } from '@poe2/tools'
import type { ToolRuntime } from '../run-tool.ts'
import type { ApiRoute, ApiUser } from './api.ts'
import type { ChatData } from './chat-data.ts'
import { chatRoutes } from './chat-routes.ts'
import { adminConversationRoutes } from './admin-conversation-routes.ts'
import { adminReportRoutes } from './admin-report-routes.ts'
import { adminUserRoutes } from './admin-user-routes.ts'
import { conversationRoutes } from './conversation-routes.ts'
import { createConversationService } from './conversation-service.ts'
import type { EnsureSessionContextInput } from './context/ensure-session-context.ts'
import { feedbackRoutes } from './feedback-routes.ts'
import { memoryRoutes } from './memory-routes.ts'
import { createShutdown, recoverInterruptedTurns } from './lifecycle.ts'
import { chatLimits } from './limits.ts'
import { createBuildUserParts } from './paste-intake.ts'
import { buildSystemPrompt } from './prompt.ts'
import { createCompactionAttempts } from './context/prepare-turn.ts'
import { messageRateGuard } from './rate-limit.ts'
import { chatSpendGuard } from './spend-guard.ts'
import { streamCheckRoute } from './stream-check.ts'
import type { ChatTurnDeps } from './turn.ts'
import { createTurnRegistry } from './turn-registry.ts'
import { usageRoutes } from './usage-routes.ts'

export function sessionPorts(
  db: Db,
  user: ApiUser,
  logger: Logger,
): EnsureSessionContextInput['ports'] {
  const data = dataForSession(db, user, { logger })
  return {
    now: () => new Date(),
    currentLeague: now => findLeagueState(db, { now }),
    memories: data.memory,
    summaries: data.summaries,
    reviews: data.memoryReviews,
    conversations: data.conversations,
  }
}

export type ChatConfig = Pick<
  Config,
  | 'CHAT_TOOL_ROUNDS'
  | 'CHAT_MODEL_CALLS'
  | 'CHAT_TOOL_CONCURRENCY'
  | 'CHAT_TOOL_SHORT_TIMEOUT_MS'
  | 'CHAT_TOOL_LONG_TIMEOUT_MS'
  | 'CHAT_MODEL_CALL_TIMEOUT_MS'
  | 'CHAT_TURN_TIMEOUT_MS'
  | 'CHAT_TOOL_ATTEMPTS'
  | 'CHAT_TOOL_FAILURES'
  | 'CHAT_SPEND_CAP_DAILY_USD'
  | 'CHAT_SPEND_CAP_MONTHLY_USD'
  | 'CHAT_MESSAGES_PER_HOUR'
  | 'CHAT_PASTE_MAX_ITEM_CHARS'
  | 'CHAT_PASTE_MAX_ITEMS'
  | 'CHAT_COMPACT_TOKENS'
  | 'CHAT_COMPACT_TURNS'
  | 'CHAT_KEEP_TURNS'
  | 'CHAT_COMPACT_MIN_FOLD'
  | 'CHAT_SESSION_CONTEXT_CHARS'
>

export type WireChatDeps = {
  db: Db
  config: Readonly<ChatConfig>
  logger: Logger
  model: Pick<ModelClient, 'bind'>
  registry: Registry
  runtime: ToolRuntime
  catalog: SkillCatalog
  /** The system module, for the start-up recovery; only `start.ts` may build it. */
  system: Parameters<typeof recoverInterruptedTurns>[0]
}

/**
 * The chat's own routes (conversations, the streamed turn, usage, the stream
 * check), the per-request data layer, and the start and stop steps. Throws a
 * `ConfigError` when the turn limits leave no call for the final answer.
 */
export function wireChat({
  db,
  config,
  logger,
  model,
  registry,
  runtime,
  catalog,
  system,
}: WireChatDeps) {
  const limits = chatLimits(config)
  const turns = createTurnRegistry()
  const caps = {
    dailyCap: config.CHAT_SPEND_CAP_DAILY_USD,
    monthlyCap: config.CHAT_SPEND_CAP_MONTHLY_USD,
  }

  const serviceFor = (data: ChatData, user: ApiUser) =>
    createConversationService({
      data,
      logger,
      turns,
      serialise: task => turns.serialise(user.id, task),
      beforeUserMessage: messageRateGuard({
        data,
        limit: config.CHAT_MESSAGES_PER_HOUR,
      }),
      buildUserParts: createBuildUserParts({
        store: data.pastedItems,
        limits: {
          maxItemChars: config.CHAT_PASTE_MAX_ITEM_CHARS,
          maxItems: config.CHAT_PASTE_MAX_ITEMS,
        },
      }),
    })

  const turn: ChatTurnDeps = {
    logger,
    registry: turns,
    model,
    toolbox: { registry, runtime },
    limits,
    instructions: buildSystemPrompt(catalog.index),
    serviceFor,
    compaction: {
      settings: {
        CHAT_COMPACT_TOKENS: config.CHAT_COMPACT_TOKENS,
        CHAT_COMPACT_TURNS: config.CHAT_COMPACT_TURNS,
        CHAT_KEEP_TURNS: config.CHAT_KEEP_TURNS,
        CHAT_COMPACT_MIN_FOLD: config.CHAT_COMPACT_MIN_FOLD,
      },
      attempts: createCompactionAttempts(),
    },
    sessionContext: {
      chars: config.CHAT_SESSION_CONTEXT_CHARS,
      portsFor: ({ user }) => sessionPorts(db, user, logger),
    },
    hooks: ({ user, data }) =>
      chatSpendGuard({
        spentSince: since => data.modelCalls.spentSince(since),
        caps,
        logger,
        userId: user.id,
      }),
  }

  const routes: ApiRoute<SessionData>[] = [
    ...conversationRoutes<ChatData>({ serviceFor }),
    ...chatRoutes({ turn }),
    ...feedbackRoutes(),
    ...memoryRoutes(),
    ...usageRoutes({ caps, messagesPerHour: config.CHAT_MESSAGES_PER_HOUR }),
    ...adminConversationRoutes(),
    ...adminReportRoutes(),
    ...adminUserRoutes({ turns }),
    streamCheckRoute(),
  ]
  const shutdown = createShutdown({ registry: turns, logger })

  return {
    routes,
    context: (user: ApiUser): SessionData =>
      dataForSession(db, user, { logger }),
    /** A failing store at start is logged, not fatal: a `streaming` row nobody writes reads as `interrupted` anyway. */
    onStart: [
      async () => {
        try {
          await recoverInterruptedTurns(system, logger)
        } catch (err) {
          logger.error({ err }, 'could not mark left-over turns interrupted')
        }
      },
    ],
    beforeClose: [() => shutdown(config.CHAT_TURN_TIMEOUT_MS)],
    turns,
  }
}
