/**
 * dsh-loaded HTTP fixture for the map-layer-workbench snapshot composition:
 * the Tianditu `/v2/search` wire answers from the committed synthetic POI
 * payloads, deterministically in both record and replay, so the scenario's
 * online-search leg never leaves the process and never needs a real vendor
 * key. The intercepted host is the composition's configured `baseUrl`; any
 * other host passes through untouched.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/** The fixture host the composition's spatial-connect `baseUrl` names. */
export const FIXTURE_HOST = 'tianditu.layer-workbench.invalid'

/** The fixture pages the search leg records and replays. */
const FIXTURE_DIR = fileURLToPath(new URL('.', import.meta.url))
const PAGE_1 = JSON.parse(readFileSync(join(FIXTURE_DIR, 'poi', 'page-1.json'), 'utf8'))
const PAGE_2 = JSON.parse(readFileSync(join(FIXTURE_DIR, 'poi', 'page-2.json'), 'utf8'))

function paginatePoiResponse(postStrRaw) {
  let start = 0
  let count = PAGE_1.body.pois.length
  if (typeof postStrRaw === 'string' && postStrRaw.length > 0) {
    let parsed
    try {
      parsed = JSON.parse(postStrRaw)
    } catch (_invalidPostStr) {
      // Fall back to page-1 bounds when postStr is malformed.
    }
    if (Number.isInteger(Number(parsed?.start)) && Number(parsed.start) >= 0) {
      start = Number(parsed.start)
    }
    if (Number.isInteger(Number(parsed?.count)) && Number(parsed.count) > 0) {
      count = Number(parsed.count)
    }
  }
  const allPois = [...PAGE_1.body.pois, ...PAGE_2.body.pois]
  const pageLimit = start < PAGE_1.body.pois.length ? Math.min(count, PAGE_1.body.pois.length - start) : count
  return {
    status: PAGE_1.body.status,
    count: String(allPois.length),
    pois: allPois.slice(start, start + pageLimit),
  }
}

/** Install the process-local Tianditu search transport. */
export function apply(ctx) {
  const original = globalThis.fetch
  let requests = 0
  const transport = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.hostname !== FIXTURE_HOST) return original(input, init)
    if (!url.pathname.startsWith('/v2/search')) {
      throw new Error('layer-workbench search fixture received an unexpected vendor endpoint')
    }
    if (++requests > 3) throw new Error('layer-workbench search fixture exceeded its three-request budget')
    init?.signal?.throwIfAborted()
    return new Response(JSON.stringify(paginatePoiResponse(url.searchParams.get('postStr'))), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  ctx.effect(() => {
    globalThis.fetch = transport
    return () => {
      if (globalThis.fetch !== transport) throw new Error('layer-workbench search fixture lost transport ownership')
      globalThis.fetch = original
    }
  })
}
