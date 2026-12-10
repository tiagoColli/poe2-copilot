import { guideLinkListSchemaOf } from '@poe2/core'
import { GuideLinkImportError, importGuideLinks } from '@poe2/db'
import { importGuideLinksOutput } from '@poe2/shapes'
import { defineTool, requireDb, ToolError } from './define.ts'

const MAX_CHAT_LINKS = 50

export const importGuideLinksTool = defineTool({
  name: 'import_guide_links',
  description:
    "Adds or updates guide links (a URL and what the user said about it), never guide text. Use only what the user typed or confirmed; never open or fetch the guide's site. Each field is one line. Links added here are stored as not reviewed. Links already reviewed are left as they are and counted skipped. At most 50 links a call.",
  input: guideLinkListSchemaOf(MAX_CHAT_LINKS),
  // Writes the shared docs table every user's kb_search reads: not for the chat.
  offeredIn: ['mcp'],
  role: 'admin',
  output: importGuideLinksOutput,
  handler: async (list, ctx) => {
    const db = requireDb(ctx)
    try {
      const { inserted, updated, unchanged, skipped } = await importGuideLinks(
        db,
        list,
        { status: 'unreviewed', keepReviewed: true },
      )
      const counts = { inserted, updated, unchanged, skipped }
      ctx.logger.info(
        { ...counts, status: 'unreviewed' },
        'guide links imported',
      )
      return { ...counts, status: 'unreviewed' as const }
    } catch (error) {
      if (error instanceof GuideLinkImportError) {
        throw new ToolError(error.message, { cause: error })
      }
      throw error
    }
  },
})
