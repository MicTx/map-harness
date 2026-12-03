/**
 * Zero-dependency Mapbox Vector Tile (MVT v2.1) protobuf encoder/decoder plus
 * DuckDB-backed tile query helpers (`ST_AsMVT` when the offline `spatial`
 * extension is loaded, otherwise parameterized bbox SQL -> JS MVT v2.1).
 *
 * @module @map-harness/spatial-storage/mvt
 */
import { createHash } from 'node:crypto'
import type { DuckDbParamValue, DuckDbQueryClient } from './duckdb.ts'
import { StorageError } from './errors.ts'

/** Maximum Web Mercator zoom admitted by the tile endpoint. */
export const MAX_MVT_ZOOM = 22

/** Default MVT layer coordinate grid extent. */
export const DEFAULT_MVT_EXTENT = 4096

/** Default tile clip buffer in MVT grid units. */
export const DEFAULT_MVT_BUFFER = 64

const MAX_MERCATOR_LAT = 85.05112877980659
const EARTH_HALF_CIRCUMFERENCE_M = 20037508.342789244

/** WGS84 bounding box `[minLon, minLat, maxLon, maxLat]`. */
export type Wgs84Bbox = readonly [number, number, number, number]

/** MVT geometry kind discriminant (Mapbox Vector Tile v2.1). */
export type MvtGeomType = 'Unknown' | 'Point' | 'LineString' | 'Polygon'

/** Scalar property value representable in MVT v2.1 feature tags. */
export type MvtScalar = string | number | boolean | bigint

/** Decoded MVT v2.1 feature. */
export interface DecodedMvtFeature {
  readonly id?: number
  readonly type: MvtGeomType
  readonly properties: Readonly<Record<string, MvtScalar>>
  readonly coordinates: readonly (readonly (readonly [number, number])[])[]
}

/** Decoded MVT v2.1 layer. */
export interface DecodedMvtLayer {
  readonly name: string
  readonly version: number
  readonly extent: number
  readonly features: readonly DecodedMvtFeature[]
}

/** Decoded MVT v2.1 tile container. */
export interface DecodedVectorTile {
  readonly layers: readonly DecodedMvtLayer[]
}

/** Minimal GeoJSON Feature shape consumed by {@link encodeGeoJsonToMvt}. */
export interface MvtInputFeature {
  readonly id?: string | number
  readonly type: 'Feature'
  readonly geometry: {
    readonly type: string
    readonly coordinates?: unknown
  } | null
  readonly properties?: Readonly<Record<string, unknown>> | null
}

/** Minimal GeoJSON FeatureCollection consumed by {@link encodeGeoJsonToMvt}. */
export interface MvtInputCollection {
  readonly type: 'FeatureCollection'
  readonly features: readonly MvtInputFeature[]
}

/** Options configuring {@link encodeGeoJsonToMvt}. */
export interface EncodeMvtOptions {
  readonly z: number
  readonly x: number
  readonly y: number
  readonly layerName?: string
  readonly extent?: number
  readonly buffer?: number
}

/** Encoded MVT v2.1 payload and cache metadata. */
export interface EncodedMvtTile {
  readonly bytes: Uint8Array
  readonly empty: boolean
  readonly featureCount: number
  readonly etag: string
  readonly engine: 'duckdb-spatial' | 'duckdb-mvt-js'
}

/** Options configuring {@link generateVectorTileFromDuckDb}. */
export interface DuckDbVectorTileOptions extends EncodeMvtOptions {
  readonly tableName?: string
  readonly parquetPath?: string
  readonly geometryColumn?: string
}

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u

/**
 * Validate integer Slippy Map tile coordinates `(z, x, y)`.
 * @param z - zoom level `[0, 22]`.
 * @param x - column `[0, 2^z - 1]`.
 * @param y - row `[0, 2^z - 1]`.
 * @throws {RangeError} when any coordinate is non-integer or out of range.
 */
export function assertValidTileCoords(z: number, x: number, y: number): void {
  if (!Number.isSafeInteger(z) || z < 0 || z > MAX_MVT_ZOOM) {
    throw new RangeError(`invalid tile zoom "${String(z)}"`)
  }
  const limit = 2 ** z
  if (!Number.isSafeInteger(x) || x < 0 || x >= limit) {
    throw new RangeError(`invalid tile x "${String(x)}" for zoom ${String(z)}`)
  }
  if (!Number.isSafeInteger(y) || y < 0 || y >= limit) {
    throw new RangeError(`invalid tile y "${String(y)}" for zoom ${String(z)}`)
  }
}

/**
 * Compute WGS84 bounds `[minLon, minLat, maxLon, maxLat]` for a Web Mercator XYZ tile.
 * @param z - zoom level.
 * @param x - tile column.
 * @param y - tile row.
 * @returns WGS84 lon/lat bounding box.
 */
export function tileBoundsWgs84(z: number, x: number, y: number): Wgs84Bbox {
  assertValidTileCoords(z, x, y)
  const scale = 2 ** z
  const minLon = (x / scale) * 360 - 180
  const maxLon = ((x + 1) / scale) * 360 - 180
  const toLat = (row: number): number => {
    const n = Math.PI - (2 * Math.PI * row) / scale
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
  }
  return [minLon, toLat(y + 1), maxLon, toLat(y)]
}

/**
 * Compute EPSG:3857 bounds `[minX, minY, maxX, maxY]` in meters for an XYZ tile.
 * @param z - zoom level.
 * @param x - tile column.
 * @param y - tile row.
 * @returns Web Mercator bounding box in meters.
 */
export function tileBoundsWebMercator(z: number, x: number, y: number): Wgs84Bbox {
  assertValidTileCoords(z, x, y)
  const tileSpan = (2 * EARTH_HALF_CIRCUMFERENCE_M) / 2 ** z
  const minX = -EARTH_HALF_CIRCUMFERENCE_M + x * tileSpan
  const maxX = minX + tileSpan
  const maxY = EARTH_HALF_CIRCUMFERENCE_M - y * tileSpan
  const minY = maxY - tileSpan
  return [minX, minY, maxX, maxY]
}

function projectToTilePixel(lon: number, lat: number, z: number, tileX: number, tileY: number, extent: number): [number, number] {
  const scale = 2 ** z
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat))
  const sinLat = Math.sin((clampedLat * Math.PI) / 180)
  const worldX = ((lon + 180) / 360) * scale
  const worldY = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale
  return [
    Math.round((worldX - tileX) * extent),
    Math.round((worldY - tileY) * extent),
  ]
}

function zigZag32(n: number): number {
  return ((n << 1) ^ (n >> 31)) >>> 0
}

function unZigZag32(u: number): number {
  return (u >>> 1) ^ -(u & 1)
}

function writeVarint(out: number[], value: number | bigint): void {
  let v = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt(value >>> 0)
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  out.push(Number(v))
}

function writeKey(out: number[], fieldNumber: number, wireType: 0 | 1 | 2 | 5): void {
  writeVarint(out, (fieldNumber << 3) | wireType)
}

function writeBytesField(out: number[], fieldNumber: number, payload: Uint8Array | readonly number[]): void {
  writeKey(out, fieldNumber, 2)
  writeVarint(out, payload.length)
  for (let i = 0; i < payload.length; i += 1) {
    out.push(payload[i]!)
  }
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function writeStringField(out: number[], fieldNumber: number, text: string): void {
  writeBytesField(out, fieldNumber, textEncoder.encode(text))
}

function writePackedUint32Field(out: number[], fieldNumber: number, ints: readonly number[]): void {
  const packed: number[] = []
  for (const int of ints) writeVarint(packed, int >>> 0)
  writeBytesField(out, fieldNumber, packed)
}

function writeDoubleField(out: number[], fieldNumber: number, value: number): void {
  writeKey(out, fieldNumber, 1)
  const buf = new ArrayBuffer(8)
  new DataView(buf).setFloat64(0, value, true)
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < 8; i += 1) out.push(bytes[i]!)
}

function encodeMvtValue(value: MvtScalar): Uint8Array {
  const out: number[] = []
  if (typeof value === 'string') {
    writeStringField(out, 1, value)
  } else if (typeof value === 'boolean') {
    writeKey(out, 7, 0)
    out.push(value ? 1 : 0)
  } else if (typeof value === 'bigint') {
    if (value >= 0n) {
      writeKey(out, 5, 0)
      writeVarint(out, value)
    } else {
      writeKey(out, 6, 0)
      writeVarint(out, (value << 1n) ^ (value >> 63n))
    }
  } else if (Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647) {
    if (value >= 0) {
      writeKey(out, 4, 0)
      writeVarint(out, value)
    } else {
      writeKey(out, 6, 0)
      writeVarint(out, zigZag32(value))
    }
  } else {
    writeDoubleField(out, 3, value)
  }
  return Uint8Array.from(out)
}

/** Twice the signed polygon ring area in Y-down screen coordinates (`> 0` clockwise, `< 0` counter-clockwise). */
function signedAreaTwice(ring: readonly (readonly [number, number])[]): number {
  let area = 0
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i]!
    const [x2, y2] = ring[(i + 1) % ring.length]!
    area += x1 * y2 - x2 * y1
  }
  return area
}

function normalizeClosedRing(
  coords: readonly unknown[],
  project: (lon: number, lat: number) => [number, number],
  wantClockwiseScreen: boolean,
): [number, number][] | null {
  if (coords.length < 3) return null
  const pts: [number, number][] = []
  for (const item of coords) {
    if (!Array.isArray(item) || item.length < 2) continue
    const lon = Number(item[0])
    const lat = Number(item[1])
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue
    pts.push(project(lon, lat))
  }
  if (pts.length < 3) return null
  const first = pts[0]!
  const last = pts[pts.length - 1]!
  if (pts.length >= 4 && first[0] === last[0] && first[1] === last[1]) {
    pts.pop()
  }
  if (pts.length < 3) return null
  const area = signedAreaTwice(pts)
  if ((wantClockwiseScreen && area < 0) || (!wantClockwiseScreen && area > 0)) {
    pts.reverse()
  }
  return pts
}

function encodePointSequence(points: readonly [number, number][]): number[] {
  if (points.length === 0) return []
  const cmds: number[] = [(1 & 0x7) | (points.length << 3)]
  let cx = 0
  let cy = 0
  for (const [px, py] of points) {
    cmds.push(zigZag32(px - cx), zigZag32(py - cy))
    cx = px
    cy = py
  }
  return cmds
}

function encodeLineSequence(lines: readonly (readonly [number, number][])[]): number[] {
  const cmds: number[] = []
  let cx = 0
  let cy = 0
  for (const line of lines) {
    if (line.length < 2) continue
    cmds.push((1 & 0x7) | (1 << 3))
    const [sx, sy] = line[0]!
    cmds.push(zigZag32(sx - cx), zigZag32(sy - cy))
    cx = sx
    cy = sy
    cmds.push((2 & 0x7) | ((line.length - 1) << 3))
    for (let i = 1; i < line.length; i += 1) {
      const [px, py] = line[i]!
      cmds.push(zigZag32(px - cx), zigZag32(py - cy))
      cx = px
      cy = py
    }
  }
  return cmds
}

function encodePolygonRings(rings: readonly (readonly [number, number][])[]): number[] {
  const cmds: number[] = []
  let cx = 0
  let cy = 0
  for (const ring of rings) {
    if (ring.length < 3) continue
    cmds.push((1 & 0x7) | (1 << 3))
    const [sx, sy] = ring[0]!
    cmds.push(zigZag32(sx - cx), zigZag32(sy - cy))
    cx = sx
    cy = sy
    cmds.push((2 & 0x7) | ((ring.length - 1) << 3))
    for (let i = 1; i < ring.length; i += 1) {
      const [px, py] = ring[i]!
      cmds.push(zigZag32(px - cx), zigZag32(py - cy))
      cx = px
      cy = py
    }
    cmds.push((7 & 0x7) | (1 << 3))
  }
  return cmds
}

function featureBboxIntersectsTile(
  geometry: NonNullable<MvtInputFeature['geometry']>,
  paddedBounds: Wgs84Bbox,
): boolean {
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  const visit = (node: unknown): void => {
    if (!Array.isArray(node)) return
    if (node.length >= 2 && typeof node[0] === 'number' && typeof node[1] === 'number') {
      const lon = node[0]
      const lat = node[1]
      if (lon < minLon) minLon = lon
      if (lon > maxLon) maxLon = lon
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
      return
    }
    for (const child of node) visit(child)
  }
  visit(geometry.coordinates)
  if (!Number.isFinite(minLon)) return false
  return maxLon >= paddedBounds[0]
    && minLon <= paddedBounds[2]
    && maxLat >= paddedBounds[1]
    && minLat <= paddedBounds[3]
}

function toLinePoints(coords: readonly unknown[], project: (lon: number, lat: number) => [number, number]): [number, number][] {
  const out: [number, number][] = []
  for (const item of coords) {
    if (!Array.isArray(item) || item.length < 2) continue
    const lon = Number(item[0])
    const lat = Number(item[1])
    if (Number.isFinite(lon) && Number.isFinite(lat)) out.push(project(lon, lat))
  }
  return out
}

function encodeFeatureGeometry(
  geometry: NonNullable<MvtInputFeature['geometry']>,
  project: (lon: number, lat: number) => [number, number],
): { readonly typeCode: 1 | 2 | 3; readonly geom: readonly number[] } | null {
  const coords = geometry.coordinates
  if (!Array.isArray(coords)) return null
  if (geometry.type === 'Point') {
    if (coords.length < 2 || typeof coords[0] !== 'number' || typeof coords[1] !== 'number') return null
    return { typeCode: 1, geom: encodePointSequence([project(coords[0], coords[1])]) }
  }
  if (geometry.type === 'MultiPoint') {
    const pts = toLinePoints(coords, project)
    if (pts.length === 0) return null
    return { typeCode: 1, geom: encodePointSequence(pts) }
  }
  if (geometry.type === 'LineString') {
    const line = toLinePoints(coords, project)
    if (line.length < 2) return null
    return { typeCode: 2, geom: encodeLineSequence([line]) }
  }
  if (geometry.type === 'MultiLineString') {
    const lines = coords
      .filter((entry): entry is unknown[] => Array.isArray(entry))
      .map(entry => toLinePoints(entry, project))
      .filter(line => line.length >= 2)
    if (lines.length === 0) return null
    return { typeCode: 2, geom: encodeLineSequence(lines) }
  }
  if (geometry.type === 'Polygon') {
    const rings: [number, number][][] = []
    for (let i = 0; i < coords.length; i += 1) {
      const ringCoords = coords[i]
      if (!Array.isArray(ringCoords)) continue
      const ring = normalizeClosedRing(ringCoords, project, i === 0)
      if (ring !== null) rings.push(ring)
    }
    if (rings.length === 0) return null
    return { typeCode: 3, geom: encodePolygonRings(rings) }
  }
  if (geometry.type === 'MultiPolygon') {
    const rings: [number, number][][] = []
    for (const poly of coords) {
      if (!Array.isArray(poly)) continue
      for (let i = 0; i < poly.length; i += 1) {
        const ringCoords = poly[i]
        if (!Array.isArray(ringCoords)) continue
        const ring = normalizeClosedRing(ringCoords, project, i === 0)
        if (ring !== null) rings.push(ring)
      }
    }
    if (rings.length === 0) return null
    return { typeCode: 3, geom: encodePolygonRings(rings) }
  }
  return null
}

function stableNumericFeatureId(rawId: string | number | undefined, fallbackIndex: number): number {
  if (typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId >= 0) return rawId
  return fallbackIndex + 1
}

function scalarProperty(value: unknown): MvtScalar | undefined {
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return undefined
}

function assertValidExtentAndBuffer(extent: number, buffer: number): void {
  if (!Number.isSafeInteger(extent) || extent <= 0) {
    throw new StorageError('invalid-mvt', `invalid MVT extent "${String(extent)}": must be a positive safe integer`)
  }
  if (!Number.isSafeInteger(buffer) || buffer < 0) {
    throw new StorageError('invalid-mvt', `invalid MVT buffer "${String(buffer)}": must be a non-negative safe integer`)
  }
}

/**
 * Encode one WGS84 GeoJSON FeatureCollection into a binary Mapbox Vector Tile v2.1.
 * @param collection - WGS84 GeoJSON FeatureCollection.
 * @param options - XYZ tile address and layer naming options.
 * @returns binary MVT payload, emptiness/count flags, and SHA-256 ETag.
 */
export function encodeGeoJsonToMvt(
  collection: MvtInputCollection,
  options: EncodeMvtOptions,
): EncodedMvtTile {
  assertValidTileCoords(options.z, options.x, options.y)
  const extent = options.extent ?? DEFAULT_MVT_EXTENT
  const buffer = options.buffer ?? DEFAULT_MVT_BUFFER
  assertValidExtentAndBuffer(extent, buffer)
  const layerName = options.layerName ?? 'features'
  const bounds = tileBoundsWgs84(options.z, options.x, options.y)
  const padFrac = buffer / extent
  const padLon = (bounds[2] - bounds[0]) * padFrac
  const padLat = (bounds[3] - bounds[1]) * padFrac
  const paddedBounds: Wgs84Bbox = [
    bounds[0] - padLon,
    bounds[1] - padLat,
    bounds[2] + padLon,
    bounds[3] + padLat,
  ]
  const project = (lon: number, lat: number): [number, number] =>
    projectToTilePixel(lon, lat, options.z, options.x, options.y, extent)

  const keys: string[] = []
  const keyIndex = new Map<string, number>()
  const values: Uint8Array[] = []
  const valueIndex = new Map<string, number>()
  const encodedFeatures: Uint8Array[] = []

  const internKey = (key: string): number => {
    const existing = keyIndex.get(key)
    if (existing !== undefined) return existing
    const idx = keys.length
    keys.push(key)
    keyIndex.set(key, idx)
    return idx
  }

  const internValue = (val: MvtScalar): number => {
    const cacheKey = `${typeof val}:${String(val)}`
    const existing = valueIndex.get(cacheKey)
    if (existing !== undefined) return existing
    const idx = values.length
    values.push(encodeMvtValue(val))
    valueIndex.set(cacheKey, idx)
    return idx
  }

  for (let i = 0; i < collection.features.length; i += 1) {
    const feature = collection.features[i]!
    if (feature.geometry === null || feature.geometry === undefined) continue
    if (!featureBboxIntersectsTile(feature.geometry, paddedBounds)) continue
    const encodedGeom = encodeFeatureGeometry(feature.geometry, project)
    if (encodedGeom === null) continue

    const tags: number[] = []
    if (feature.properties !== undefined && feature.properties !== null) {
      for (const [propKey, propRaw] of Object.entries(feature.properties)) {
        const scalar = scalarProperty(propRaw)
        if (scalar === undefined) continue
        tags.push(internKey(propKey), internValue(scalar))
      }
    }

    const featOut: number[] = []
    writeKey(featOut, 1, 0)
    writeVarint(featOut, stableNumericFeatureId(feature.id, i))
    if (tags.length > 0) writePackedUint32Field(featOut, 2, tags)
    writeKey(featOut, 3, 0)
    writeVarint(featOut, encodedGeom.typeCode)
    writePackedUint32Field(featOut, 4, encodedGeom.geom)
    encodedFeatures.push(Uint8Array.from(featOut))
  }

  if (encodedFeatures.length === 0) {
    const emptyBytes = new Uint8Array(0)
    return {
      bytes: emptyBytes,
      empty: true,
      featureCount: 0,
      etag: `"mvt-empty-${options.z}-${options.x}-${options.y}"`,
      engine: 'duckdb-mvt-js',
    }
  }

  const layerOut: number[] = []
  writeKey(layerOut, 15, 0)
  writeVarint(layerOut, 2)
  writeStringField(layerOut, 1, layerName)
  for (const feat of encodedFeatures) writeBytesField(layerOut, 2, feat)
  for (const key of keys) writeStringField(layerOut, 3, key)
  for (const val of values) writeBytesField(layerOut, 4, val)
  writeKey(layerOut, 5, 0)
  writeVarint(layerOut, extent)

  const tileOut: number[] = []
  writeBytesField(tileOut, 3, layerOut)
  const bytes = Uint8Array.from(tileOut)
  const etag = `"${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}"`
  return {
    bytes,
    empty: false,
    featureCount: encodedFeatures.length,
    etag,
    engine: 'duckdb-mvt-js',
  }
}

class ByteReader {
  private readonly view: DataView
  private readonly bytes: Uint8Array
  offset = 0

  constructor(bytes: Uint8Array, start = 0, end = bytes.byteLength) {
    this.bytes = bytes.subarray(start, end)
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength)
  }

  eof(): boolean {
    return this.offset >= this.bytes.byteLength
  }

  readVarintBig(): bigint {
    let result = 0n
    let shift = 0n
    while (this.offset < this.bytes.byteLength) {
      const byte = BigInt(this.bytes[this.offset++]!)
      result |= (byte & 0x7fn) << shift
      if ((byte & 0x80n) === 0n) return result
      shift += 7n
    }
    throw new StorageError('invalid-mvt', 'truncated varint in MVT payload')
  }

  readVarint(): number {
    return Number(this.readVarintBig())
  }

  readBytes(): Uint8Array {
    const len = this.readVarint()
    const slice = this.bytes.subarray(this.offset, this.offset + len)
    if (slice.byteLength !== len) throw new StorageError('invalid-mvt', 'truncated length-delimited field in MVT payload')
    this.offset += len
    return slice
  }

  readFloat32(): number {
    const val = this.view.getFloat32(this.offset, true)
    this.offset += 4
    return val
  }

  readFloat64(): number {
    const val = this.view.getFloat64(this.offset, true)
    this.offset += 8
    return val
  }

  skip(wireType: number): void {
    if (wireType === 0) void this.readVarintBig()
    else if (wireType === 1) this.offset += 8
    else if (wireType === 2) void this.readBytes()
    else if (wireType === 5) this.offset += 4
    else throw new StorageError('invalid-mvt', `unsupported protobuf wire type ${String(wireType)}`)
  }
}

function decodeMvtValue(bytes: Uint8Array): MvtScalar {
  const reader = new ByteReader(bytes)
  let out: MvtScalar = ''
  while (!reader.eof()) {
    const key = reader.readVarint()
    const field = key >>> 3
    const wire = key & 0x7
    if (field === 1 && wire === 2) out = textDecoder.decode(reader.readBytes())
    else if (field === 2 && wire === 5) out = reader.readFloat32()
    else if (field === 3 && wire === 1) out = reader.readFloat64()
    else if (field === 4 && wire === 0) out = Number(BigInt.asIntN(64, reader.readVarintBig()))
    else if (field === 5 && wire === 0) out = Number(reader.readVarintBig())
    else if (field === 6 && wire === 0) {
      const raw = reader.readVarintBig()
      const signed = (raw >> 1n) ^ -(raw & 1n)
      out = signed >= BigInt(Number.MIN_SAFE_INTEGER) && signed <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(signed)
        : signed
    } else if (field === 7 && wire === 0) out = reader.readVarint() !== 0
    else reader.skip(wire)
  }
  return out
}

function decodeGeometryCommands(commands: readonly number[]): [number, number][][] {
  const rings: [number, number][][] = []
  let current: [number, number][] | null = null
  let cx = 0
  let cy = 0
  let i = 0
  while (i < commands.length) {
    const cmdInt = commands[i++]!
    const id = cmdInt & 0x7
    const count = cmdInt >>> 3
    if (id === 1) {
      for (let k = 0; k < count; k += 1) {
        cx += unZigZag32(commands[i++]!)
        cy += unZigZag32(commands[i++]!)
        if (current !== null) rings.push(current)
        current = [[cx, cy]]
      }
    } else if (id === 2) {
      if (current === null) current = []
      for (let k = 0; k < count; k += 1) {
        cx += unZigZag32(commands[i++]!)
        cy += unZigZag32(commands[i++]!)
        current.push([cx, cy])
      }
    } else if (id === 7) {
      if (current !== null && current.length > 0) {
        current.push([current[0]![0], current[0]![1]])
        rings.push(current)
        current = null
      }
    } else {
      throw new StorageError('invalid-mvt', `unknown MVT geometry command id ${String(id)}`)
    }
  }
  if (current !== null) rings.push(current)
  return rings
}

function geomTypeFromCode(code: number): MvtGeomType {
  if (code === 1) return 'Point'
  if (code === 2) return 'LineString'
  if (code === 3) return 'Polygon'
  return 'Unknown'
}

/**
 * Decode binary MVT v2.1 protobuf bytes into structured layers and tile-space features.
 * @param bytes - binary MVT payload.
 * @returns decoded vector tile layers and features.
 */
export function decodeVectorTile(bytes: Uint8Array): DecodedVectorTile {
  const tileReader = new ByteReader(bytes)
  const layers: DecodedMvtLayer[] = []
  while (!tileReader.eof()) {
    const tileKey = tileReader.readVarint()
    if ((tileKey >>> 3) !== 3 || (tileKey & 0x7) !== 2) {
      tileReader.skip(tileKey & 0x7)
      continue
    }
    const layerBytes = tileReader.readBytes()
    const layerReader = new ByteReader(layerBytes)
    let name = ''
    let version = 1
    let extent = DEFAULT_MVT_EXTENT
    const keys: string[] = []
    const values: MvtScalar[] = []
    const rawFeatures: Uint8Array[] = []
    while (!layerReader.eof()) {
      const k = layerReader.readVarint()
      const field = k >>> 3
      const wire = k & 0x7
      if (field === 1 && wire === 2) name = textDecoder.decode(layerReader.readBytes())
      else if (field === 2 && wire === 2) rawFeatures.push(layerReader.readBytes())
      else if (field === 3 && wire === 2) keys.push(textDecoder.decode(layerReader.readBytes()))
      else if (field === 4 && wire === 2) values.push(decodeMvtValue(layerReader.readBytes()))
      else if (field === 5 && wire === 0) extent = layerReader.readVarint()
      else if (field === 15 && wire === 0) version = layerReader.readVarint()
      else layerReader.skip(wire)
    }
    const features: DecodedMvtFeature[] = rawFeatures.map(featureBytes => {
      const fr = new ByteReader(featureBytes)
      let id: number | undefined
      let type: MvtGeomType = 'Unknown'
      const tagInts: number[] = []
      const geomInts: number[] = []
      while (!fr.eof()) {
        const fk = fr.readVarint()
        const field = fk >>> 3
        const wire = fk & 0x7
        if (field === 1 && wire === 0) {
          id = fr.readVarint()
        } else if (field === 2 && wire === 2) {
          const packed = new ByteReader(fr.readBytes())
          while (!packed.eof()) tagInts.push(packed.readVarint())
        } else if (field === 3 && wire === 0) {
          type = geomTypeFromCode(fr.readVarint())
        } else if (field === 4 && wire === 2) {
          const packed = new ByteReader(fr.readBytes())
          while (!packed.eof()) geomInts.push(packed.readVarint())
        } else {
          fr.skip(wire)
        }
      }
      const properties: Record<string, MvtScalar> = {}
      for (let i = 0; i + 1 < tagInts.length; i += 2) {
        const kName = keys[tagInts[i]!]
        const vVal = values[tagInts[i + 1]!]
        if (kName !== undefined && vVal !== undefined) properties[kName] = vVal
      }
      return {
        ...(id === undefined ? {} : { id }),
        type,
        properties,
        coordinates: decodeGeometryCommands(geomInts),
      }
    })
    layers.push({ name, version, extent, features })
  }
  return { layers }
}

async function queryNativeStAsMvt(
  handle: DuckDbQueryClient,
  sql: string,
  params: readonly DuckDbParamValue[],
): Promise<readonly { readonly mvt?: Uint8Array | null; readonly feature_count?: number }[] | null> {
  try {
    return await handle.all<{ readonly mvt?: Uint8Array | null; readonly feature_count?: number }>(sql, params)
  } catch (_stAsMvtError) {
    // Fall back cleanly to JS MVT encoding if ST_AsMVT is unavailable on this table shape.
    return null
  }
}

function parseMvtJson(raw: string, fieldName: string): unknown {
  try {
    return JSON.parse(raw)
  } catch (error: unknown) {
    throw new StorageError(
      'invalid-mvt',
      `invalid JSON in DuckDB ${fieldName} column: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * Generate an MVT v2.1 tile from a session DuckDB handle (native `ST_AsMVT` when
 * the local `spatial` extension is loaded, or parameterized bbox query -> JS MVT).
 * @param handle - DuckDB query client exposing `hasSpatialExtension`.
 * @param options - target XYZ tile coordinate and table or Parquet source.
 * @returns encoded MVT v2.1 tile with engine provenance.
 */
export async function generateVectorTileFromDuckDb(
  handle: DuckDbQueryClient & { readonly hasSpatialExtension: boolean },
  options: DuckDbVectorTileOptions,
): Promise<EncodedMvtTile> {
  assertValidTileCoords(options.z, options.x, options.y)
  const layerName = options.layerName ?? 'features'
  const extent = options.extent ?? DEFAULT_MVT_EXTENT
  const buffer = options.buffer ?? DEFAULT_MVT_BUFFER
  assertValidExtentAndBuffer(extent, buffer)
  const bounds = tileBoundsWgs84(options.z, options.x, options.y)
  const padFrac = buffer / extent
  const padLon = (bounds[2] - bounds[0]) * padFrac
  const padLat = (bounds[3] - bounds[1]) * padFrac

  if (options.parquetPath === undefined && options.tableName === undefined) {
    throw new StorageError('invalid-mvt', 'generateVectorTileFromDuckDb requires either parquetPath or tableName')
  }
  if (options.tableName !== undefined && !IDENTIFIER_PATTERN.test(options.tableName)) {
    throw new StorageError('invalid-mvt', `unsafe SQL identifier "${options.tableName}"`)
  }
  if (options.geometryColumn !== undefined && !IDENTIFIER_PATTERN.test(options.geometryColumn)) {
    throw new StorageError('invalid-mvt', `unsafe geometry column identifier "${options.geometryColumn}"`)
  }

  const fromClause = options.parquetPath !== undefined
    ? 'read_parquet($5)'
    : `"${options.tableName!}"`
  const params: DuckDbParamValue[] = [
    bounds[0] - padLon,
    bounds[1] - padLat,
    bounds[2] + padLon,
    bounds[3] + padLat,
    ...(options.parquetPath !== undefined ? [options.parquetPath] : []),
  ]

  if (handle.hasSpatialExtension) {
    const geomCol = options.geometryColumn ?? 'geom'
    const mvtRows = await queryNativeStAsMvt(
      handle,
      `WITH tile_features AS (
         SELECT ST_AsMVTGeom(
           ST_Transform("${geomCol}", 'EPSG:4326', 'EPSG:3857'),
           ST_TileEnvelope(${options.z}, ${options.x}, ${options.y}),
           ${extent},
           ${buffer},
           true
         ) AS geom
         FROM ${fromClause}
         WHERE maxx >= $1 AND minx <= $3 AND maxy >= $2 AND miny <= $4
       )
       SELECT ST_AsMVT(tile_features, '${layerName.replaceAll("'", "''")}', ${extent}, 'geom') AS mvt,
              COUNT(*)::INTEGER AS feature_count
       FROM tile_features
       WHERE geom IS NOT NULL`,
      params,
    )
    const first = mvtRows?.[0]
    if (first?.mvt instanceof Uint8Array && first.mvt.byteLength > 0) {
      const etag = `"${createHash('sha256').update(first.mvt).digest('hex').slice(0, 24)}"`
      return {
        bytes: first.mvt,
        empty: false,
        featureCount: Number(first.feature_count ?? 1),
        etag,
        engine: 'duckdb-spatial',
      }
    }
  }

  const rows = await handle.all<Record<string, unknown>>(
    `SELECT * FROM ${fromClause} WHERE maxx >= $1 AND minx <= $3 AND maxy >= $2 AND miny <= $4`,
    params,
  )
  const features: MvtInputFeature[] = []
  for (const row of rows) {
    const geomRaw = row.geom_json ?? row.geometry_json ?? row.g ?? row.geometry
    const propsRaw = row.props_json ?? row.properties_json ?? row.p ?? row.properties
    let geometry: MvtInputFeature['geometry'] = null
    if (typeof geomRaw === 'string') {
      const parsed = parseMvtJson(geomRaw, 'geometry')
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && 'type' in parsed) {
        geometry = parsed as MvtInputFeature['geometry']
      }
    } else if (typeof geomRaw === 'object' && geomRaw !== null && !Array.isArray(geomRaw) && 'type' in geomRaw) {
      geometry = geomRaw as MvtInputFeature['geometry']
    }
    let properties: Record<string, unknown> = {}
    if (typeof propsRaw === 'string') {
      const parsed = parseMvtJson(propsRaw, 'properties')
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        properties = parsed as Record<string, unknown>
      }
    } else if (typeof propsRaw === 'object' && propsRaw !== null && !Array.isArray(propsRaw)) {
      properties = propsRaw as Record<string, unknown>
    } else {
      for (const [key, value] of Object.entries(row)) {
        if (['minx', 'miny', 'maxx', 'maxy', 'geom_json', 'geometry_json', 'props_json', 'properties_json', 'geom', 'geometry'].includes(key)) continue
        properties[key] = value
      }
    }
    const fid = typeof row.feature_index === 'number' && Number.isSafeInteger(row.feature_index) && row.feature_index >= 0
      ? row.feature_index
      : typeof row.id === 'number' || typeof row.id === 'string'
        ? row.id
        : undefined
    features.push({
      ...(fid === undefined ? {} : { id: fid }),
      type: 'Feature',
      geometry,
      properties,
    })
  }
  return encodeGeoJsonToMvt({ type: 'FeatureCollection', features }, options)
}
