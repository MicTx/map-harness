/**
 * Single schema source of truth converter for spatial tools: derives Zod input
 * schemas (and normalized JSON Schema descriptors) directly from each
 * `ToolDefinition.parameters` compiled by `defineTool`, eliminating duplicate
 * manual Zod definitions in `@map-harness/arcgis-mcp`.
 * @module @map-harness/map-tools/schema-registry
 */
import { z } from 'zod'

/** One compiled JSON Schema node emitted by `defineTool()`. */
export type CompiledSchemaNode = {
  readonly type?: string
  readonly description?: string
  readonly title?: string
  readonly enum?: readonly (string | number | boolean | null)[]
  readonly const?: string | number | boolean | null
  readonly items?: CompiledSchemaNode
  readonly properties?: Readonly<Record<string, CompiledSchemaNode>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean | CompiledSchemaNode
  readonly oneOf?: readonly CompiledSchemaNode[]
  readonly minimum?: number
  readonly maximum?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly pattern?: string
  readonly minItems?: number
  readonly maxItems?: number
}

function isSchemaNode(value: unknown): value is CompiledSchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function withDescription<T extends z.ZodTypeAny>(schema: T, node: CompiledSchemaNode): T {
  let result: z.ZodTypeAny = schema
  if (typeof node.description === 'string' && node.description.length > 0) {
    result = result.describe(node.description)
  }
  if (typeof node.title === 'string' && node.title.length > 0) {
    result = result.meta({ title: node.title })
  }
  return result as T
}

function scalarLiteralsSchema(values: readonly (string | number | boolean | null)[]): z.ZodTypeAny {
  if (values.length === 0) return z.never()
  if (values.every((entry): entry is string => typeof entry === 'string')) {
    const [first, ...rest] = values
    return z.enum([first!, ...rest])
  }
  const literals: z.ZodTypeAny[] = values.map(entry => z.literal(entry))
  const [first, second, ...rest] = literals
  if (second === undefined) return first!
  return z.union([first!, second, ...rest])
}

/**
 * Convert one compiled JSON Schema node into a Zod schema preserving enums,
 * constants, nested object strictness, array items, unions, and descriptions.
 * @param node - compiled JSON Schema node from `ToolDefinition.parameters`.
 * @returns equivalent Zod schema for MCP validation and `tools/list` export.
 */
export function jsonSchemaNodeToZod(node: CompiledSchemaNode): z.ZodTypeAny {
  if (Array.isArray(node.oneOf) && node.oneOf.length > 0) {
    const branches = node.oneOf.map(branch => jsonSchemaNodeToZod(branch))
    const [first, second, ...rest] = branches
    const union = second === undefined ? first! : z.union([first!, second, ...rest])
    return withDescription(union, node)
  }

  if (Object.hasOwn(node, 'const') && node.const !== undefined) {
    return withDescription(z.literal(node.const), node)
  }

  switch (node.type) {
    case 'string': {
      if (Array.isArray(node.enum)) return withDescription(scalarLiteralsSchema(node.enum), node)
      let str = z.string()
      if (typeof node.minLength === 'number') str = str.min(node.minLength)
      if (typeof node.maxLength === 'number') str = str.max(node.maxLength)
      if (typeof node.pattern === 'string') str = str.regex(new RegExp(node.pattern))
      return withDescription(str, node)
    }
    case 'number': {
      if (Array.isArray(node.enum)) return withDescription(scalarLiteralsSchema(node.enum), node)
      let num = z.number()
      if (typeof node.minimum === 'number') num = num.min(node.minimum)
      if (typeof node.maximum === 'number') num = num.max(node.maximum)
      return withDescription(num, node)
    }
    case 'integer': {
      if (Array.isArray(node.enum)) return withDescription(scalarLiteralsSchema(node.enum), node)
      let int = z.number().int()
      if (typeof node.minimum === 'number') int = int.min(node.minimum)
      if (typeof node.maximum === 'number') int = int.max(node.maximum)
      return withDescription(int, node)
    }
    case 'boolean':
      return withDescription(
        Array.isArray(node.enum) ? scalarLiteralsSchema(node.enum) : z.boolean(),
        node,
      )
    case 'null':
      return withDescription(z.null(), node)
    case 'array': {
      const itemSchema = isSchemaNode(node.items) ? jsonSchemaNodeToZod(node.items) : z.unknown()
      let arr = z.array(itemSchema)
      if (typeof node.minItems === 'number') arr = arr.min(node.minItems)
      if (typeof node.maxItems === 'number') arr = arr.max(node.maxItems)
      return withDescription(arr, node)
    }
    case 'object': {
      if (isSchemaNode(node.properties)) {
        const required = new Set(Array.isArray(node.required) ? node.required : [])
        const shape: Record<string, z.ZodTypeAny> = {}
        for (const [key, propNode] of Object.entries(node.properties)) {
          if (!isSchemaNode(propNode)) continue
          const field = jsonSchemaNodeToZod(propNode)
          shape[key] = required.has(key) ? field : field.optional()
        }
        const objectSchema = node.additionalProperties === false
          ? z.object(shape).strict()
          : isSchemaNode(node.additionalProperties)
            ? z.object(shape).catchall(jsonSchemaNodeToZod(node.additionalProperties))
            : z.looseObject(shape)
        return withDescription(objectSchema, node)
      }
      const fallback = node.additionalProperties === false
        ? z.strictObject({})
        : isSchemaNode(node.additionalProperties)
          ? z.record(z.string(), jsonSchemaNodeToZod(node.additionalProperties))
          : z.record(z.string(), z.unknown())
      return withDescription(fallback, node)
    }
    default:
      // Unconstrained `type: 'json'` compiles to an annotation-only node without `type`.
      return withDescription(z.unknown(), node)
  }
}

/**
 * Convert a `ToolDefinition.parameters` root object schema into a strict Zod
 * object schema suitable for `@modelcontextprotocol/server` `registerTool`.
 * @param parameters - root JSON Schema object produced by `defineTool()`.
 * @returns strict Zod object schema preserving every property, required flag, and description.
 */
export function toolParametersToZodObject(
  parameters: Readonly<Record<string, unknown>>,
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const propertiesNode = isSchemaNode(parameters.properties) ? parameters.properties : {}
  const requiredList = Array.isArray(parameters.required) ? parameters.required : []
  const required = new Set(requiredList.filter((item): item is string => typeof item === 'string'))
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const [key, rawNode] of Object.entries(propertiesNode)) {
    if (!isSchemaNode(rawNode)) continue
    const field = jsonSchemaNodeToZod(rawNode)
    shape[key] = required.has(key) ? field : field.optional()
  }
  return z.object(shape).strict()
}
