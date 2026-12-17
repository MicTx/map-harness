/**
 * Lead-authored local provider script for the map Computer Use lane. It drives
 * the real `cua` tool over the in-process map backend: application discovery,
 * a screenshot observation, a click, a keyboard pan, a verifying screenshot,
 * and the `map_use` compatibility finish. Values come from preceding tool
 * results; no visual decision is scripted.
 */

const models = {
  data: [{
    id: 'deepseek-flash',
    input_modalities: ['text', 'image'],
    output_modalities: ['text'],
    api_capabilities: {
      anthropic_messages: { system_prompt_update: 'in-history', tool_update: 'addition-only' },
    },
  }],
}

/** The text payload of the latest result for one tool-use id. */
function resultText(messages, toolUseId) {
  for (const message of [...messages].reverse()) {
    for (const block of [...(message.content ?? [])].reverse()) {
      if (block.type !== 'tool_result' || block.tool_use_id !== toolUseId) continue
      for (const content of block.content ?? []) {
        if (content.type === 'text') return content.text
      }
    }
  }
  throw new Error(`The map-cua script found no result text for ${toolUseId}`)
}

/** Parse one JSON tool result. */
function resultJson(messages, toolUseId) {
  const text = resultText(messages, toolUseId)
  let parsed
  try { parsed = JSON.parse(text) } catch (error) {
    throw new Error(`Result ${toolUseId} is not JSON (${error instanceof Error ? error.message : String(error)}): ${text.slice(0, 600)}`)
  }
  if (parsed === null || typeof parsed !== 'object') throw new Error(`Result ${toolUseId} is not an object`)
  return parsed
}

/** The app handle issued by getApp. */
function appHandleOf(messages) {
  const app = resultJson(messages, 'cua-app')
  if (typeof app.appHandle !== 'string' || app.appHandle.length === 0) {
    throw new Error(`getApp returned no appHandle: ${JSON.stringify(app)}`)
  }
  return app.appHandle
}

/** The pixel size of one named screenshot result. */
function screenshotSize(messages, toolUseId) {
  const metadata = resultJson(messages, toolUseId)
  if (typeof metadata.pixelWidth !== 'number' || typeof metadata.pixelHeight !== 'number') {
    throw new Error(`Screenshot ${toolUseId} returned no pixel dimensions: ${JSON.stringify(metadata)}`)
  }
  return { width: metadata.pixelWidth, height: metadata.pixelHeight }
}

const steps = [
  () => ({ id: 'cua-app', name: 'cua', input: { method: 'getApp', params: { selector: 'map' } } }),
  messages => ({ id: 'cua-windows', name: 'cua', input: { method: 'listWindows', params: { appHandle: appHandleOf(messages) } } }),
  messages => ({
    id: 'cua-shot-1',
    name: 'cua',
    input: { method: 'screenshot', params: { appHandle: appHandleOf(messages), windowId: 'main' } },
  }),
  messages => ({
    id: 'cua-state-1',
    name: 'cua',
    input: { method: 'getState', params: { appHandle: appHandleOf(messages), windowId: 'main' } },
  }),
  messages => {
    const { width, height } = screenshotSize(messages, 'cua-shot-1')
    return {
      id: 'cua-click',
      name: 'cua',
      input: {
        method: 'click',
        params: { appHandle: appHandleOf(messages), windowId: 'main', x: Math.round(width / 2), y: Math.round(height * 0.45) },
      },
    }
  },
  messages => ({
    id: 'cua-shot-2',
    name: 'cua',
    input: { method: 'screenshot', params: { appHandle: appHandleOf(messages), windowId: 'main' } },
  }),
  messages => ({
    id: 'cua-key',
    name: 'cua',
    input: { method: 'pressKey', params: { appHandle: appHandleOf(messages), key: 'ArrowRight' } },
  }),
  messages => ({
    id: 'cua-state-2',
    name: 'cua',
    input: { method: 'getState', params: { appHandle: appHandleOf(messages), windowId: 'main' } },
  }),
  () => ({ id: 'cua-finish', name: 'map_use', input: { action: 'finish' } }),
]

/**
 * Create the local provider handler for the map-cua composition lane.
 * @param options - shared composition response helpers.
 * @returns fixture state: recorded requests and the final-request promise.
 */
export function createMapCuaModelFixture({ isTitleRequest, textResponse, toolResponse }) {
  const requests = []
  const mainRequests = []
  let mainStep = 0
  const finalRequest = Promise.withResolvers()

  async function serve(request, response) {
    const path = new URL(request.url, 'http://127.0.0.1').pathname
    if (request.method === 'GET' && path.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(models))
      return
    }
    if (request.method === 'POST' && path.endsWith('/files')) {
      request.resume()
      response.writeHead(404, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { type: 'not_found', message: 'Local fixture uses inline image input.' } }))
      return
    }
    if (request.method !== 'POST' || !path.endsWith('/messages')) {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"type":"not_found"}}')
      return
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of request) {
      bytes += chunk.length
      if (bytes > 32 * 1024 * 1024) {
        response.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push(parsed)
    if (isTitleRequest(parsed)) {
      response.writeHead(200, { 'content-type': 'text/event-stream' }).end(textResponse('map computer use'))
      return
    }
    const index = mainStep++
    mainRequests.push(parsed)
    if (index === steps.length) finalRequest.resolve(parsed)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (index < steps.length) response.end(toolResponse([steps[index](parsed.messages)]))
    else response.end(textResponse('map computer use noted'))
  }

  return {
    requests,
    mainRequests,
    handler: serve,
    waitForFinalRequest: () => finalRequest.promise,
  }
}
