/**
 * Stable 32-bit content digest shared by protocol modules. Canonical JSON
 * keeps the identity independent of object insertion order at the call site.
 * @module @map-harness/map-container/stable-digest
 */

function canonicalJson(value: unknown): string | undefined {
  if (value !== null && typeof value === 'object' && 'toJSON' in value
    && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    value = (value as { toJSON(): unknown }).toJSON()
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined
  }
  if (value === null || typeof value !== 'object'
    || value instanceof Number || value instanceof String || value instanceof Boolean) {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${Array.from(value, item => canonicalJson(item) ?? 'null').join(',')}]`
  }
  const record = value as Record<string, unknown>
  const pairs: string[] = []
  for (const key of Object.keys(record).sort()) {
    const serialized = canonicalJson(record[key])
    if (serialized !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${serialized}`)
    }
  }
  return `{${pairs.join(',')}}`
}

/**
 * Digest one JSON value with FNV-1a over its canonical serialization.
 * @param value - the JSON value to digest.
 * @returns a zero-padded 32-bit hex digest.
 */
export function stableDigestOf(value: unknown): string {
  const json = canonicalJson(value) ?? 'null'
  let hash = 0x811c9dc5
  for (let at = 0; at < json.length; at += 1) {
    hash ^= json.charCodeAt(at)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
