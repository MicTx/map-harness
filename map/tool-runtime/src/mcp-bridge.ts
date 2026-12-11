/**
 * MCP interoperability bridge:
 * - {@link jsonSchemaToStandardSchema}: adapts raw JSON Schema objects into
 *   `@standard-schema/spec` V1 (`StandardSchemaV1` + `StandardJSONSchemaV1`)
 *   objects compatible with `@modelcontextprotocol/server@2.0.0`.
 * - {@link createExternalMcpToolPack}: bridges external MCP tool catalogs into
 *   deferred {@link ToolPack}s while respecting `annotations.readOnlyHint`.
 * @module @map-harness/tool-runtime/mcp-bridge
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { createMcpToolDefinition, McpToolError, type McpResult } from '@deepseek-ai/dsh-mcp-client'
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { specTypeSchemas, type Client, type JsonSchemaType } from '@modelcontextprotocol/client'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv'
import {
  defineToolPack,
  type PipelineCapability,
  type SpatialToolInput,
  type ToolConcurrencyPolicy,
  type ToolExposureTier,
  type ToolPack,
} from './pack.ts'

/** One validation issue conforming to `@standard-schema/spec` V1. */
export interface StandardSchemaIssue {
  readonly message: string
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined
}

/** Validation result conforming to `@standard-schema/spec` V1. */
export type StandardSchemaValidationResult<Output = Record<string, unknown>> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] }

/** Combined StandardSchemaV1 + StandardJSONSchemaV1 contract accepted by `@modelcontextprotocol/server@2.0.0`. */
export interface StandardSchemaWithJson<
  Input = Record<string, unknown>,
  Output = Input,
> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
    readonly validate: (
      value: unknown,
      options?: { readonly libraryOptions?: Record<string, unknown> | undefined } | undefined,
    ) => StandardSchemaValidationResult<Output> | Promise<StandardSchemaValidationResult<Output>>
    readonly jsonSchema: {
      readonly input: (options: {
        readonly target: string
        readonly libraryOptions?: Record<string, unknown> | undefined
      }) => Record<string, unknown>
      readonly output: (options: {
        readonly target: string
        readonly libraryOptions?: Record<string, unknown> | undefined
      }) => Record<string, unknown>
    }
  }
}

/** Supported return shapes for an optional custom validator passed to {@link jsonSchemaToStandardSchema}. */
export type CustomJsonSchemaValidator<Output = Record<string, unknown>> = (
  value: unknown,
) =>
  | boolean
  | readonly string[]
  | { readonly valid: boolean; readonly errorMessage?: string; readonly error?: string; readonly errors?: readonly string[] }
  | StandardSchemaValidationResult<Output>

/** Normalize any custom validator return value into a StandardSchema V1 result. */
function normalizeCustomValidation<Output>(
  value: unknown,
  outcome: ReturnType<CustomJsonSchemaValidator<Output>>,
): StandardSchemaValidationResult<Output> {
  if (typeof outcome === 'boolean') {
    return outcome
      ? { value: value as Output }
      : { issues: [{ message: 'Input failed JSON Schema validation' }] }
  }
  if (Array.isArray(outcome)) {
    return outcome.length === 0
      ? { value: value as Output }
      : { issues: outcome.map(message => ({ message: String(message) })) }
  }
  if (typeof outcome === 'object' && outcome !== null && 'valid' in outcome) {
    if (outcome.valid) return { value: value as Output }
    const messages = outcome.errors && outcome.errors.length > 0
      ? outcome.errors
      : [outcome.errorMessage ?? outcome.error ?? 'Input failed JSON Schema validation']
    return { issues: messages.map(message => ({ message })) }
  }
  return outcome as StandardSchemaValidationResult<Output>
}

/**
 * Wrap a raw JSON Schema object as a `@standard-schema/spec` V1 schema implementing
 * both `StandardSchemaV1` (`validate`) and `StandardJSONSchemaV1` (`jsonSchema`),
 * directly usable with `@modelcontextprotocol/server@2.0.0` `McpServer.registerTool`.
 * @param jsonSchema - plain JSON Schema object describing tool input or output.
 * @param validateFn - optional custom validator; defaults to `AjvJsonSchemaValidator`.
 * @returns a StandardSchemaV1 + StandardJSONSchemaV1 wrapper.
 */
export function jsonSchemaToStandardSchema<
  Input = Record<string, unknown>,
  Output = Input,
>(
  jsonSchema: Record<string, unknown>,
  validateFn?: CustomJsonSchemaValidator<Output>,
): StandardSchemaWithJson<Input, Output> {
  const schemaSnapshot = structuredClone(jsonSchema)
  let compiledAjv: ((input: unknown) => { valid: boolean; errorMessage?: string | undefined }) | undefined
  let compileError: string | undefined

  if (validateFn === undefined) {
    try {
      const provider = new AjvJsonSchemaValidator()
      compiledAjv = provider.getValidator(schemaSnapshot as JsonSchemaType)
    } catch (error: unknown) {
      compileError = error instanceof Error ? error.message : String(error)
    }
  }

  return {
    '~standard': {
      version: 1,
      vendor: '@map-harness/tool-runtime',
      validate(value: unknown): StandardSchemaValidationResult<Output> {
        if (validateFn !== undefined) {
          return normalizeCustomValidation(value, validateFn(value))
        }
        if (compileError !== undefined || compiledAjv === undefined) {
          return {
            issues: [{ message: `JSON Schema compilation failed: ${compileError ?? 'unknown error'}` }],
          }
        }
        try {
          const checked = compiledAjv(value)
          if (checked.valid) {
            return { value: value as Output }
          }
          return {
            issues: [{ message: checked.errorMessage ?? 'Input failed JSON Schema validation' }],
          }
        } catch (error: unknown) {
          return {
            issues: [{ message: error instanceof Error ? error.message : String(error) }],
          }
        }
      },
      jsonSchema: {
        input(): Record<string, unknown> {
          return structuredClone(schemaSnapshot)
        },
        output(): Record<string, unknown> {
          return structuredClone(schemaSnapshot)
        },
      },
    },
  }
}

/** MCP tool annotations standardized by the Model Context Protocol specification. */
export interface ExternalMcpToolAnnotations {
  readonly title?: string | undefined
  readonly readOnlyHint?: boolean | undefined
  readonly destructiveHint?: boolean | undefined
  readonly idempotentHint?: boolean | undefined
  readonly openWorldHint?: boolean | undefined
}

/** Descriptor for one external MCP tool discovered from a server or client. */
export interface ExternalMcpToolDescriptor {
  readonly name: string
  readonly description?: string
  readonly inputSchema: Record<string, unknown>
  readonly outputSchema?: unknown
  readonly annotations?: ExternalMcpToolAnnotations
  readonly taskRequired?: boolean
}

/** Structural service contract accepted by {@link createExternalMcpToolPack}. */
export interface ExternalMcpService {
  /** Return the current advertised tools, via either `catalog()` or static `tools`. */
  catalog?(): readonly ExternalMcpToolDescriptor[]
  readonly tools?: readonly ExternalMcpToolDescriptor[]
  /** Invoke one upstream MCP tool by its raw server name. */
  callTool(
    name: string,
    args: Record<string, unknown>,
    execution: ToolExecution,
  ): Promise<unknown>
}

/** Options customizing how an external MCP connection is packaged into a {@link ToolPack}. */
export interface ExternalMcpPackOptions {
  /** Override pack id (defaults to `mcp:<connectionId>`). */
  readonly packId?: string
  /** Human-readable pack title (defaults to `MCP: <connectionId>`). */
  readonly title?: string
  /** Pack description shown in catalog index. */
  readonly description?: string
  /** Additional pack-level search keywords. */
  readonly keywords?: readonly string[]
  /** Optional guidance surfaced when the pack is activated. */
  readonly guidance?: string
  /** Default exposure tier for bridged tools (defaults to `'deferred'`). */
  readonly exposure?: ToolExposureTier
  /** Prefix public tool names as `mcp__<connectionId>__<rawName>` (default `true`). */
  readonly qualifyNames?: boolean
  /** Optional Cordis context enabling rich attachment/image projection via `dsh-mcp-client`. */
  readonly ctx?: Context
  /** Pipeline capability assigned when `annotations.readOnlyHint` is not `true` (default `'unsupported'`). */
  readonly nonReadOnlyPipeline?: PipelineCapability
}

const MAX_PUBLIC_NAME_LENGTH = 64
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/gu
const HASH_LENGTH = 12

/** Derive a deterministic DeepSeek-safe tool name `mcp__<connectionId>__<rawName>`. */
function qualifyMcpToolName(connectionId: string, rawName: string): string {
  const joined = `mcp__${connectionId}__${rawName}`
  const normalized = joined.replace(INVALID_NAME_CHARS, '_')
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) return normalized
  const hash = createHash('sha256').update(`${connectionId}\0${rawName}`).digest('hex').slice(0, HASH_LENGTH)
  return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`
}

/** Render a standalone MCP result without requiring a full Cordis context. */
function extractStandaloneText(content: readonly JsonValue[], rawName: string): string {
  const parts: string[] = []
  for (const item of content) {
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>
      if (record['type'] === 'text' && typeof record['text'] === 'string') {
        parts.push(record['text'])
      } else if (record['type'] === 'resource_link' && typeof record['uri'] === 'string') {
        parts.push(`Resource link: ${String(record['name'] ?? record['uri'])} (${record['uri']})`)
      } else if (typeof record['type'] === 'string') {
        parts.push(`[${record['type']} content]`)
      }
    }
  }
  return parts.length > 0 ? parts.join('\n') : `(${rawName} returned no text content)`
}

/** Create a standalone ToolDefinition when no Cordis Context is supplied to {@link createExternalMcpToolPack}. */
function createStandaloneMcpToolDefinition(
  publicName: string,
  descriptor: ExternalMcpToolDescriptor,
  service: ExternalMcpService,
): ToolDefinition {
  const rawName = descriptor.name
  return {
    name: publicName,
    description: descriptor.description ?? '',
    parameters: descriptor.inputSchema,
    output: {
      schema: {
        type: 'object',
        properties: {
          content: { type: 'array', items: {} },
          structuredContent: {},
        },
        required: ['content'],
        additionalProperties: false,
      },
      render(_args: unknown, value: JsonValue): ContentBlock[] {
        const result = value as McpResult
        return [{ type: 'text', text: extractStandaloneText(result.content, rawName) }]
      },
    },
    async execute(args: unknown, exec): Promise<McpResult> {
      if (descriptor.taskRequired === true) {
        throw new McpToolError(
          `Tool "${rawName}" requires task-based execution, which this bridge does not support`,
          'MCP_UNSUPPORTED_TASK_EXECUTION',
        )
      }
      const argsObj = (typeof args === 'object' && args !== null && !Array.isArray(args)
        ? args
        : {}) as Record<string, unknown>
      const raw = await service.callTool(rawName, argsObj, exec)
      const parsed = specTypeSchemas.CallToolResult['~standard'].validate(raw)
      if (parsed.issues !== undefined) {
        throw new McpToolError(
          `Tool "${rawName}" returned an invalid MCP result: ${parsed.issues.map(i => i.message).join('; ')}`,
          'MCP_INVALID_RESULT',
        )
      }
      const result = parsed.value
      const content = result.content as JsonValue[]
      if (result.isError === true) {
        throw new McpToolError(extractStandaloneText(content, rawName), 'MCP_TOOL_ERROR')
      }
      return {
        content,
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent as JsonValue }
          : {}),
      }
    },
  }
}

/**
 * Bridge an external MCP connection/service into a deferred {@link ToolPack}.
 * Respects `annotations.readOnlyHint`: read-only tools receive `'safe'` concurrency
 * and `'read'` pipeline capability; non-read-only or unannotated tools fail closed
 * with `'exclusive'` concurrency and `'unsupported'` (or configured) pipeline capability.
 * @param connectionId - stable local connection/server identifier.
 * @param service - external MCP service exposing tool descriptors and `callTool`.
 * @param options - optional pack naming, exposure, context, and pipeline overrides.
 * @returns a normalized {@link ToolPack} ready for `ToolPackRegistry` registration.
 */
export function createExternalMcpToolPack(
  connectionId: string,
  service: ExternalMcpService,
  options: ExternalMcpPackOptions = {},
): ToolPack {
  const id = options.packId ?? `mcp:${connectionId}`
  const title = options.title ?? `MCP: ${connectionId}`
  const description = options.description ?? `External MCP tools bridged from connection "${connectionId}".`
  const exposure: ToolExposureTier = options.exposure ?? 'deferred'
  const qualify = options.qualifyNames ?? true
  const descriptors = service.catalog ? service.catalog() : (service.tools ?? [])

  const tools: SpatialToolInput[] = descriptors.map((descriptor) => {
    const publicName = qualify ? qualifyMcpToolName(connectionId, descriptor.name) : descriptor.name
    const isReadOnly = descriptor.annotations?.readOnlyHint === true
    const concurrency: ToolConcurrencyPolicy = isReadOnly ? 'safe' : 'exclusive'
    const pipeline: PipelineCapability = isReadOnly ? 'read' : (options.nonReadOnlyPipeline ?? 'unsupported')

    const definition: ToolDefinition = options.ctx !== undefined
      ? createMcpToolDefinition(options.ctx, {
        name: publicName,
        rawName: descriptor.name,
        description: descriptor.description ?? '',
        inputSchema: descriptor.inputSchema,
        ...(descriptor.outputSchema !== undefined ? { outputSchema: descriptor.outputSchema } : {}),
        ...(descriptor.taskRequired === true ? { taskRequired: true } : {}),
        call: (args, execution) => service.callTool(descriptor.name, args, execution),
      })
      : createStandaloneMcpToolDefinition(publicName, descriptor, service)

    const keywords: string[] = [
      connectionId,
      descriptor.name,
      ...(descriptor.annotations?.title ? [descriptor.annotations.title] : []),
      ...(isReadOnly ? ['readonly', 'read'] : []),
    ]

    return {
      definition,
      exposure,
      concurrency,
      pipeline,
      ...(descriptor.annotations?.title !== undefined ? { summary: descriptor.annotations.title } : {}),
      keywords,
    }
  })

  return defineToolPack({
    id,
    title,
    description,
    defaultExposure: exposure,
    keywords: ['mcp', connectionId, ...(options.keywords ?? [])],
    ...(options.guidance !== undefined ? { guidance: options.guidance } : {}),
    tools,
  })
}

/**
 * Discover tools from an active `@modelcontextprotocol/client` {@link Client} via
 * `listTools()` and bridge them into a deferred {@link ToolPack}.
 * @param connectionId - stable local connection identifier.
 * @param client - connected MCP SDK client.
 * @param options - optional pack configuration and cancellation signal.
 * @returns a normalized {@link ToolPack} wrapping the client's tools.
 */
export async function createExternalMcpToolPackFromClient(
  connectionId: string,
  client: Client,
  options: ExternalMcpPackOptions & { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): Promise<ToolPack> {
  const response = await client.listTools(
    undefined,
    options.signal !== undefined ? { signal: options.signal } : undefined,
  )
  const descriptors: ExternalMcpToolDescriptor[] = response.tools.map((tool) => ({
    name: tool.name,
    ...(tool.description !== undefined ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
    ...(tool.execution?.taskSupport === 'required' ? { taskRequired: true } : {}),
  }))

  const service: ExternalMcpService = {
    catalog: () => descriptors,
    callTool: (name, args, execution) => client.callTool(
      { name, arguments: args },
      {
        signal: execution.signal,
        ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
      },
    ),
  }
  return createExternalMcpToolPack(connectionId, service, options)
}
