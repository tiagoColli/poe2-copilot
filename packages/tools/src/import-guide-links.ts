import { guideLinkListSchema } from '@poe2/core'
import { GuideLinkImportError, importGuideLinks } from '@poe2/db'
import { defineTool, requireDb, ToolError } from './define.ts'

export const importGuideLinksTool = defineTool({
  name: 'import_guide_links',
  description:
    "Adds or updates guide links (a URL and what the user said about it), never guide text. Use only what the user typed or confirmed; never open or fetch the guide's site. Each field is one line. Links added here are stored as not reviewed.",
  input: guideLinkListSchema,
  handler: async (list, ctx) => {
    const db = requireDb(ctx)
    try {
      const { inserted, updated, unchanged } = await importGuideLinks(
        db,
        list,
        { status: 'unreviewed' },
      )
      ctx.logger.info(
        { inserted, updated, unchanged, status: 'unreviewed' },
        'guide links imported',
      )
      return { inserted, updated, unchanged, status: 'unreviewed' as const }
    } catch (error) {
      if (error instanceof GuideLinkImportError) {
        throw new ToolError(error.message, { cause: error })
      }
      throw error
    }
  },
})
