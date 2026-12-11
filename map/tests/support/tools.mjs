/** Mount the upstream services needed by Map tool fixtures that use native dispatch. */
import * as NativeToolRegistry from '../../../packages/core/tool-registry-native/lib/index.js'
import SystemPrompt from '../../../packages/core/system-prompt/lib/index.js'
import ToolsService from '../../../packages/core/tools/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'

/** Supply a real projection registry, prompt, tool service, and native root. */
export async function mountMapTestTools(ctx) {
  if (ctx.get('sessionProjections') === undefined) await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  await ctx.plugin(NativeToolRegistry)
}
