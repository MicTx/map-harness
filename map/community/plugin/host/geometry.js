/** Bounded display geometry and spherical measurements for named geographic layers. */

const RAD = Math.PI / 180
const EARTH_KM = 6371.0088
const MAX_LAYERS = 8
const MAX_FEATURES = 200
const MAX_POSITIONS = 2000

/** Reject malformed tool JSON without echoing input values into the transcript.
 * @param {boolean} condition - Whether the input meets the constraint.
 * @param {string} reason - Public guidance for correcting the argument.
 */
export function check(condition, reason) {
  if (!condition) throw new TypeError('INVALID_ARGS — ' + reason)
}

/** Check the complete list of admitted object members.
 * @param {unknown} value - Parsed input.
 * @param {string[]} keys - Admitted fields, including optional ones.
 */
export function fields(value, keys) {
  check(value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key)), 'Expected an object with only the declared fields.')
}

/** Trim a printable label or query.
 * @param {unknown} value - Text from a tool argument or provider.
 * @returns {string} Nonempty plain text.
 */
export function label(value) {
  check(typeof value === 'string' && value.length <= 128 && value.trim() !== ''
    && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value), 'Use 1–128 printable characters for names and queries.')
  return value.trim()
}

function position(point) {
  check(Array.isArray(point) && point.length === 2
    && Number.isFinite(point[0]) && Math.abs(point[0]) <= 180
    && Number.isFinite(point[1]) && Math.abs(point[1]) <= 90,
  'Use [longitude, latitude] in degrees within ±180 and ±90.')
  return point
}

/** Construct a named GeoJSON point after checking coordinates and text.
 * @param {unknown} name - Display name.
 * @param {unknown} coordinates - Geographic pair.
 * @returns {object} Point with no additional properties.
 */
export function namedPoint(name, coordinates) {
  return { type: 'Feature', geometry: { type: 'Point', coordinates: position(coordinates) }, properties: { name: label(name) } }
}

function lengthKm(path) {
  let length = 0
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1]
    const [x2, y2] = path[i]
    const h = Math.sin((y2 - y) * RAD / 2) ** 2
      + Math.cos(y * RAD) * Math.cos(y2 * RAD) * Math.sin((x2 - x) * RAD / 2) ** 2
    length += 2 * EARTH_KM * Math.asin(Math.sqrt(Math.min(1, h)))
  }
  return length
}

// Integrate the smaller longitude span at each edge, including dateline crossings.
function ringKm2(ring) {
  const last = ring.at(-1)
  check(last[0] === ring[0][0] && last[1] === ring[0][1], 'Close each polygon ring with its first point.')
  let area = 0
  let winding = 0
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1]
    const [x2, y2] = ring[i]
    const delta = ((x2 - x + 540) % 360) - 180
    check(delta !== -180, 'Split 180-degree edges into shorter segments.')
    winding += delta
    area += delta * RAD * (Math.sin(y * RAD) + Math.sin(y2 * RAD))
  }
  check(Math.abs(winding) < 1e-6 && area !== 0, 'Use non-degenerate rings that do not enclose a pole.')
  return Math.abs(area) * EARTH_KM ** 2 / 2
}

/** Accept up to eight named layers. Validate shape, geographic ranges and ring closure.
 * Polygon measurements assume simple exteriors with disjoint interior holes.
 * @param {unknown} layers - Model-supplied layers.
 * @returns {object[]} Canonical display layers with optional aggregate length and area.
 */
export function measureLayers(layers) {
  check(Array.isArray(layers) && layers.length && layers.length <= MAX_LAYERS, 'Supply 1–8 layers.')
  let featureCount = 0
  let positions = 0
  const names = new Set()
  function path(points, min) {
    check(Array.isArray(points) && points.length >= min, 'Supply at least two line points or four ring points.')
    positions += points.length
    check(positions <= MAX_POSITIONS, 'Use at most 2,000 positions across all layers.')
    return points.map(position)
  }
  return layers.map(layer => {
    fields(layer, ['name', 'features'])
    const name = label(layer.name)
    check(!names.has(name), 'Give each layer a unique name.')
    names.add(name)
    check(Array.isArray(layer.features) && layer.features.length, 'Add at least one feature per layer.')
    featureCount += layer.features.length
    check(featureCount <= MAX_FEATURES, 'Use at most 200 features across all layers.')
    let length
    let area
    const features = layer.features.map(feature => {
      fields(feature, ['type', 'properties', 'geometry'])
      check(feature.type === 'Feature', 'Use GeoJSON Features.')
      fields(feature.properties, ['name'])
      fields(feature.geometry, ['type', 'coordinates'])
      const { type, coordinates } = feature.geometry
      const title = label(feature.properties.name)
      if (type === 'Point') {
        positions++
        check(positions <= MAX_POSITIONS, 'Use at most 2,000 positions across all layers.')
        return namedPoint(title, coordinates)
      }
      if (type === 'LineString') {
        length = (length ?? 0) + lengthKm(path(coordinates, 2))
      } else {
        check(type === 'Polygon' && Array.isArray(coordinates) && coordinates.length > 0,
          'Use Point, LineString or Polygon with at least one ring.')
        let net = 0
        for (const [index, ring] of coordinates.entries()) {
          const part = ringKm2(path(ring, 4))
          net += index === 0 ? part : -part
        }
        check(net > 0, 'Keep polygon holes smaller than the exterior ring.')
        area = (area ?? 0) + net
      }
      return { type: 'Feature', geometry: { type, coordinates }, properties: { name: title } }
    })
    return {
      name, features,
      ...(length === undefined ? {} : { lengthKm: Number(length.toFixed(6)) }),
      ...(area === undefined ? {} : { areaKm2: Number(area.toFixed(6)) }),
    }
  })
}
