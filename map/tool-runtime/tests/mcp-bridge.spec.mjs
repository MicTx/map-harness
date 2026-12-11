import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import {
  createExternalMcpToolPack,
  createExternalMcpToolPackFromClient,
  jsonSchemaToStandardSchema,
} from '../src/mcp-bridge.ts'

test('jsonSchemaToStandardSchema produces @standard-schema/spec V1 compatible with @modelcontextprotocol/server@2.0.0', async () => {
  const inputSchema = {
    type: 'object',
    properties: {
      radius: { type: 'number', minimum: 1 },
      unit: { type: 'string', enum: ['meters', 'kilometers'] },
    },
    required: ['radius'],
    additionalProperties: false,
  }

  const standard = jsonSchemaToStandardSchema(inputSchema)
  assert.equal(standard['~standard'].version, 1)
  assert.deepEqual(standard['~standard'].jsonSchema.input({ target: 'draft-2020-12' }), inputSchema)

  const server = new McpServer({ name: 'test-geo-mcp', version: '0.1.0' }, { capabilities: {} })
  server.registerTool(
    'compute_buffer',
    {
      description: 'Compute a buffer distance',
      inputSchema: standard,
      annotations: { readOnlyHint: true },
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify({ radius: args.radius, unit: args.unit ?? 'meters' }) }],
      structuredContent: { radius: args.radius, unit: args.unit ?? 'meters' },
    }),
  )

  const client = new Client({ name: 'test-client', version: '0.1.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)

  try {
    const listed = await client.listTools()
    assert.equal(listed.tools.length, 1)
    assert.equal(listed.tools[0]?.name, 'compute_buffer')
    assert.deepEqual(listed.tools[0]?.inputSchema.required, ['radius'])

    const okRes = await client.callTool({
      name: 'compute_buffer',
      arguments: { radius: 500, unit: 'meters' },
    })
    assert.equal(okRes.isError, undefined)
    assert.deepEqual(okRes.structuredContent, { radius: 500, unit: 'meters' })

    // Invalid input (radius below minimum) is rejected by McpServer via ~standard.validate as an MCP tool error.
    const badRes = await client.callTool({ name: 'compute_buffer', arguments: { radius: -5 } })
    assert.equal(badRes.isError, true)
    assert.match(badRes.content?.[0]?.text ?? '', /Input validation error/)

    // Custom validateFn support.
    const custom = jsonSchemaToStandardSchema(
      { type: 'object', properties: { tag: { type: 'string' } }, required: ['tag'] },
      value => (typeof value === 'object' && value !== null && value.tag === 'ok'
        ? true
        : ['tag must equal "ok"']),
    )
    assert.deepEqual(custom['~standard'].validate({ tag: 'ok' }), { value: { tag: 'ok' } })
    assert.deepEqual(custom['~standard'].validate({ tag: 'bad' }), {
      issues: [{ message: 'tag must equal "ok"' }],
    })
  } finally {
    await client.close()
    await server.close()
  }
})

test('createExternalMcpToolPack bridges external MCP connections into deferred ToolPacks respecting readOnlyHint', async () => {
  const service = {
    catalog: () => [
      {
        name: 'query_features',
        description: 'Read spatial features',
        inputSchema: { type: 'object', properties: { bbox: { type: 'string' } } },
        annotations: { readOnlyHint: true, title: 'Query Features' },
      },
      {
        name: 'delete_layer',
        description: 'Delete a remote layer',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      {
        name: 'unannotated_op',
        description: 'Operation without annotations',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    async callTool(name, args) {
      return {
        content: [{ type: 'text', text: `called ${name}:${JSON.stringify(args)}` }],
        structuredContent: { name, args },
      }
    },
  }

  const pack = createExternalMcpToolPack('osm', service)
  assert.equal(pack.id, 'mcp:osm')
  assert.equal(pack.defaultExposure, 'deferred')
  assert.equal(pack.tools.length, 3)

  const querySpec = pack.tools.find(t => t.definition.name === 'mcp__osm__query_features')
  const deleteSpec = pack.tools.find(t => t.definition.name === 'mcp__osm__delete_layer')
  const unannotatedSpec = pack.tools.find(t => t.definition.name === 'mcp__osm__unannotated_op')

  assert.equal(querySpec?.exposure, 'deferred')
  assert.equal(querySpec?.concurrency, 'safe')
  assert.equal(querySpec?.pipeline, 'read')

  assert.equal(deleteSpec?.exposure, 'deferred')
  assert.equal(deleteSpec?.concurrency, 'exclusive')
  assert.equal(deleteSpec?.pipeline, 'unsupported')

  assert.equal(unannotatedSpec?.concurrency, 'exclusive')
  assert.equal(unannotatedSpec?.pipeline, 'unsupported')

  const execRes = await querySpec?.definition.execute(
    { bbox: '0,0,1,1' },
    {
      callId: ToolCallId('mcp-1'),
      rootCallId: ToolCallId('mcp-1'),
      name: 'mcp__osm__query_features',
      arguments: { bbox: '0,0,1,1' },
      token: Symbol('t'),
      signal: new AbortController().signal,
      deferContext() {},
      concludeTurn() {},
    },
  )
  assert.deepEqual(execRes.structuredContent, { name: 'query_features', args: { bbox: '0,0,1,1' } })
})

test('createExternalMcpToolPackFromClient discovers tools from a live MCP Client', async () => {
  const server = new McpServer({ name: 'remote-gis', version: '0.1.0' }, { capabilities: {} })
  server.registerTool(
    'ping_read',
    {
      description: 'Read-only ping',
      inputSchema: jsonSchemaToStandardSchema({ type: 'object', properties: { msg: { type: 'string' } } }),
      annotations: { readOnlyHint: true },
    },
    async ({ msg }) => ({ content: [{ type: 'text', text: `pong:${String(msg ?? '')}` }] }),
  )

  const client = new Client({ name: 'bridge-client', version: '0.1.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)

  try {
    const pack = await createExternalMcpToolPackFromClient('remote', client)
    assert.equal(pack.tools.length, 1)
    assert.equal(pack.tools[0]?.definition.name, 'mcp__remote__ping_read')
    assert.equal(pack.tools[0]?.concurrency, 'safe')
    assert.equal(pack.tools[0]?.pipeline, 'read')

    const res = await pack.tools[0]?.definition.execute(
      { msg: 'hello' },
      {
        callId: ToolCallId('mcp-live-1'),
        rootCallId: ToolCallId('mcp-live-1'),
        name: 'mcp__remote__ping_read',
        arguments: { msg: 'hello' },
        token: Symbol('t'),
        signal: new AbortController().signal,
        deferContext() {},
        concludeTurn() {},
      },
    )
    assert.deepEqual(res.content, [{ type: 'text', text: 'pong:hello' }])
  } finally {
    await client.close()
    await server.close()
  }
})
