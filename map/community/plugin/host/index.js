/** DSH tool registrations for map viewing and local or opt-in Tianditu search. */
import { check, fields, label, measureLayers, namedPoint } from './geometry.js'

/** Loader name shared by the map bundle and its host contribution. */
export const name = 'dsh-plugin-map'
/** The native tool registry owns registration lifetime. */
export const inject = ['tools']

const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false })
const array = items => ({ type: 'array', items })
const text = { type: 'string' }
const number = { type: 'number' }
const coordinates = { ...array(number), description: '[longitude, latitude] in degrees' }
const feature = object({
  type: { type: 'string', enum: ['Feature'] },
  properties: object({ name: text }),
  geometry: object({
    type: { type: 'string', enum: ['Point', 'LineString', 'Polygon'] },
    coordinates: {
      oneOf: [coordinates, array(coordinates), array(array(coordinates))],
      description: 'GeoJSON [longitude,latitude], a line of pairs, or an array of closed polygon rings.',
    },
  }),
})
const layer = { name: text, features: array(feature) }
const point = object({ name: text, coordinates })
const searchLimit = 10
const responseLimit = 256 * 1024

const output = {
  schema: object({
    source: { type: 'string', enum: ['local', 'tianditu'] },
    layers: array(object({ ...layer, lengthKm: number, areaKm2: number }, ['name', 'features'])),
  }),
  render(_args, value) {
    return [{ type: 'text', text: JSON.stringify(value) }]
  },
  presentationMeta(_args, { source, layers }) {
    return { kind: 'dsh-plugin-map/v1', source, layers }
  },
}

const view = {
  name: 'map_view',
  environment: 'independent',
  description: 'Display named WGS84 GeoJSON layers offline. Return spherical line length (km) and polygon area (km²) per layer. '
    + 'Use simple polygons with disjoint interior holes. Limits: 8 layers, 200 total features and 2,000 positions. Use only a name property.',
  parameters: object({ layers: array(object(layer)) }),
  output,
  async execute(args, { signal }) {
    signal.throwIfAborted()
    fields(args, ['layers'])
    return { source: 'local', layers: measureLayers(args.layers) }
  },
}

function offline(query, points) {
  check(Array.isArray(points) && points.length > 0 && points.length <= 200, 'Supply 1–200 local points.')
  const match = query.toLowerCase()
  return points.map(item => {
    fields(item, ['name', 'coordinates'])
    return namedPoint(item.name, item.coordinates)
  }).filter(item => item.properties.name.toLowerCase().includes(match))
}

async function readPage(response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > responseLimit) {
    await response.body?.cancel()
    throw new Error('POI response unavailable')
  }
  const chunks = []
  let bytes = 0
  // Breaking a ReadableStream iterator cancels the remaining response.
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > responseLimit) throw new Error('Oversized POI response')
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

function decodePage(page, key) {
  const status = page.returncode ?? page.code ?? page.status?.infocode ?? page.status
  if (status !== undefined && !['0', '100', '200', '1000', '10000'].includes(String(status))) {
    throw new Error('POI search refused')
  }
  const count = typeof page.count === 'string' && /^\d+$/u.test(page.count) ? Number(page.count) : page.count
  const rows = page.pois === undefined && count === 0 ? [] : page.pois
  if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(rows) || rows.length > searchLimit
    || rows.length > count || (count > 0 && !rows.length)) throw new Error('Invalid POI page')
  return rows.map(row => {
    const pair = typeof row.lonlat === 'string' ? row.lonlat.split(',') : row.lonlat
    if (!Array.isArray(pair) || pair.length !== 2 || row.name.includes(key)) throw new Error('Invalid POI')
    const position = pair.map(n => typeof n === 'string' && n.trim() ? Number(n) : n)
    return namedPoint(row.name, position)
  })
}

async function online(query, signal) {
  const key = process.env.DSH_PLUGIN_MAP_TIANDITU_KEY?.trim()
  if (!key) throw new Error('SEARCH_NOT_CONFIGURED — Set DSH_PLUGIN_MAP_TIANDITU_KEY on the host or search supplied points offline.')
  try {
    const url = new URL('https://api.tianditu.gov.cn/v2/search')
    url.searchParams.set('type', 'query')
    url.searchParams.set('postStr', JSON.stringify({ keyWord: query, queryType: 4, start: 0, count: searchLimit, level: 12, show: '2' }))
    url.searchParams.set('tk', key)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    const response = await fetch(url, { redirect: 'error', signal: deadline })
    const page = await readPage(response)
    deadline.throwIfAborted()
    return decodePage(page, key)
  } catch (_providerFailure) {
    // Network exceptions may contain the request URL, and vendor errors can repeat credentials.
    signal.throwIfAborted()
    throw new Error('SEARCH_UNAVAILABLE — Check the Tianditu service and host key, or search supplied points offline.')
  }
}

const search = {
  name: 'map_search',
  environment: 'independent',
  description: 'Find named points and display matches. Default local search matches a substring in 1–200 provided points. '
    + 'Only with permission to send this query to Tianditu, set provider to tianditu and omit points. '
    + 'It returns up to 10 CGCS2000 results for approximate geographic display. Never pass credentials.',
  parameters: object({
    query: { ...text, description: '1–128 characters' },
    points: array(point),
    provider: { type: 'string', enum: ['local', 'tianditu'], default: 'local' },
  }, ['query']),
  output,
  async execute(args, { signal }) {
    signal.throwIfAborted()
    fields(args, ['query', 'points', 'provider'])
    const query = label(args.query)
    const source = args.provider === undefined ? 'local' : args.provider
    check(source === 'local' || source === 'tianditu', 'Select local or tianditu.')
    check(source === 'local' || !Object.hasOwn(args, 'points'), 'Omit points for online searches.')
    const features = source === 'local' ? offline(query, args.points) : await online(query, signal)
    return { source, layers: features.length ? [{ name: query, features }] : [] }
  },
}

/** Register both tools in the current scope. DSH disposes their effects on unload.
 * @param {object} ctx - Cordis context with the tools service.
 */
export function apply(ctx) {
  ctx.tools.register(view)
  ctx.tools.register(search)
}
