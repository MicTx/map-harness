import type { ToolDefinition, ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  DIRECT_SPATIAL_HANDLERS,
  SPATIAL_MCP_TOOL_NAMES,
  toolParametersToZodObject,
} from '@map-harness/map-tools'
import { McpServer, type CallToolResult, type ServerContext } from '@modelcontextprotocol/server'

/** Resolve the trusted ToolRuntime execution bound to one MCP request. */
export type ExecutionResolver = (context: ServerContext) => ToolExecution

/** Narrow one handler value to MCP structuredContent. */
function structuredResult(toolName: string, value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${toolName} returned a non-object structured result`)
  }
  return value as Record<string, unknown>
}

/** Convert the MCP-bound execution to the current map handlers' run context. */
function toolRunContext(execution: ToolExecution): ToolRunContext {
  const unsupported = (operation: string): never => {
    throw new Error(`ArcGIS MCP map handlers do not support ${operation}`)
  }
  return {
    ...execution,
    deferContext: () => unsupported('deferred context'),
    concludeTurn: () => unsupported('turn conclusion'),
  }
}

/** Convert one direct map tool result into the MCP content vocabulary. */
async function executeMapTool(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  context: ServerContext,
  resolveExecution: ExecutionResolver,
): Promise<CallToolResult> {
  try {
    context.mcpReq.signal.throwIfAborted()
    const value = await tool.execute(args, toolRunContext(resolveExecution(context)))
    const structuredContent = structuredResult(tool.name, value)
    const rendered = tool.output.render(args, structuredContent as JsonValue)
    const content = rendered.map((block) => {
      if (block.type === 'text') {
        return { type: 'text' as const, text: block.text }
      }
      // The observation image block carries an attachment descriptor, never
      // raw bytes; map it to a resource link the MCP client resolves through
      // the attachment plane instead of re-reading the store.
      if (block.type === 'image') {
        const attachment = (block as { attachment?: { attachmentId?: unknown; mediaType?: unknown; name?: unknown } }).attachment
        if (typeof attachment?.attachmentId === 'string') {
          return {
            type: 'resource_link' as const,
            uri: `attachment://${attachment.attachmentId}`,
            name: typeof attachment.name === 'string' ? attachment.name : attachment.attachmentId,
            ...(typeof attachment.mediaType === 'string' ? { mimeType: attachment.mediaType } : {}),
          }
        }
      }
      throw new Error(`${tool.name} produced unsupported non-text model content`)
    })
    return { content, structuredContent }
  } catch (error: unknown) {
    if (context.mcpReq.signal.aborted) throw error
    const message = error instanceof Error ? error.message : String(error)
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof (error as { readonly code?: unknown }).code === 'string'
      ? (error as { readonly code: string }).code
      : undefined
    const name = error instanceof Error && error.name ? error.name : 'Error'
    return {
      isError: true,
      content: [{ type: 'text', text: message }],
      _meta: {
        error: {
          name,
          ...(code === undefined ? {} : { code }),
          message,
        },
      },
    }
  }
}

/**
 * Register the fixed spatial catalog (`SPATIAL_MCP_TOOL_NAMES`, 75 tools) on
 * one MCP server, deriving every Zod input schema directly from the single
 * source of truth in `DIRECT_SPATIAL_HANDLERS` and dispatching to those exact
 * handlers.
 * @param server - in-process MCP server receiving the registrations.
 * @param resolveExecution - trusted request metadata resolver.
 */
export function registerArcgisMapTools(server: McpServer, resolveExecution: ExecutionResolver): void {
  for (const toolName of SPATIAL_MCP_TOOL_NAMES) {
    const tool = DIRECT_SPATIAL_HANDLERS[toolName]
    server.registerTool(toolName, {
      description: tool.description,
      inputSchema: toolParametersToZodObject(tool.parameters),
    }, (args, context) => executeMapTool(tool, args, context, resolveExecution))
  }
}
