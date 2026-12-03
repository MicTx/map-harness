/**
 * The visible sanitization plane: credentials, user data, geometry payloads,
 * and arbitrary filesystem paths never pass into logs, metric labels, or the
 * diagnostic export. Every replacement is *visible* — the returned record
 * lists what was redacted, so a suppression is never silent.
 *
 * Rules:
 *
 * - **Credential-bearing keys** (`token`, `secret`, `credential`, `password`,
 *   `apiKey`, `authorization`, `cookie`, … matched case-insensitively by
 *   fragment) replace their value with `[redacted:<key>]`.
 * - **Geometry payloads** (`geometry`, `coordinates`, `features`, `geom`,
 *   `raster` keys with object/array values) replace with
 *   `{ obsRedacted: 'geometry' }` — summaries and counts may pass, full
 *   geometry may not.
 * - **Absolute filesystem paths** (POSIX `/…` and Windows `X:\…` string
 *   values) replace with `<path>`; logs carry references, never host paths.
 * - **Size and depth bounds**: objects deeper than the limit and arrays over
 *   the item cap truncate with a visible marker instead of silently shrinking
 *   or growing without bound.
 *
 * @module @map-harness/spatial-observability/sanitize
 */

/** Maximum object depth the sanitizer walks; deeper values collapse to a marker. */
export const SANITIZE_MAX_DEPTH = 6

/** Maximum array items the sanitizer keeps; the rest collapse to a marker. */
export const SANITIZE_MAX_ITEMS = 32

/** Credential key fragments (case-insensitive substring match on key names). */
export const OBS_SENSITIVE_KEY_FRAGMENTS = [
  'token',
  'secret',
  'credential',
  'password',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'privatekey',
  'private_key',
] as const

/** Keys whose object/array values are geometry payloads. */
export const OBS_GEOMETRY_KEYS = ['geometry', 'coordinates', 'features', 'geom', 'raster'] as const

/** The placeholder an absolute filesystem path collapses to. */
export const PATH_PLACEHOLDER = '<path>'

/** POSIX absolute path (`/…`, at least two segments so `/` alone stays untouched). */
const POSIX_PATH_PATTERN = /^\/[^\s/]+(?:\/[^\s/]+)+\/?$/

/** Inline POSIX absolute path (not preceded by URL/path characters such as `://` or `foo/`). */
const INLINE_POSIX_PATH_PATTERN = /(?<![:/A-Za-z0-9_.-])\/[^\s/,;]+(?:\/[^\s/,;]+)+\/?/g

/** Windows drive path (`X:\…` or `X:/…` with at least one separator). */
const WINDOWS_PATH_PATTERN = /^[A-Za-z]:[\\/][^\s]+(?:[\\/][^\s]+)*$/

/** Inline Windows drive path inside a longer string. */
const INLINE_WINDOWS_PATH_PATTERN = /(?<![A-Za-z0-9_.-])[A-Za-z]:[\\/][^\s,;]+/g

/** Inline credential assignment (`token=...`, `api_key:...`, `tk=...`, `key=...`) inside a longer string. */
const INLINE_CREDENTIAL_PATTERN = /\b(?:token|secret|credential|password|apikey|api_key|authorization|tk|key)\s*[=:]\s*(?:Bearer\s+)?\S+/gi

/** Inline Bearer credential inside a longer string. */
const INLINE_BEARER_PATTERN = /\bBearer\s+\S+/gi

/** Inline `sk-...` API key token inside a longer string. */
const INLINE_SK_PATTERN = /\bsk-[A-Za-z0-9_-]{6,}/g

/** One sanitization result: the safe value plus the visible redaction list. */
export interface SanitizeResult {
  /** The sanitized value (safe for logs, labels' neighborhood, and exports). */
  readonly value: unknown
  /** One human-readable entry per redaction/truncation, in walk order. */
  readonly redactions: readonly string[]
}

/**
 * Sanitize one value for the observability plane.
 * @param value - the raw caller value (any JSON-ish shape; cycles are handled).
 * @param options - `maxDepth` (default {@link SANITIZE_MAX_DEPTH}) and `maxItems` (default {@link SANITIZE_MAX_ITEMS}).
 * @returns the sanitized value with its visible redaction list.
 */
export function sanitizeValue(
  value: unknown,
  options: { maxDepth?: number; maxItems?: number } = {},
): SanitizeResult {
  const maxDepth = options.maxDepth ?? SANITIZE_MAX_DEPTH
  const maxItems = options.maxItems ?? SANITIZE_MAX_ITEMS
  const redactions: string[] = []
  const sanitized = walk(value, 0, '', redactions, maxDepth, maxItems, new WeakSet())
  return { value: sanitized, redactions }
}

/**
 * Sanitize one record (object of caller fields) for a log record or export.
 * @param fields - the raw fields record.
 * @param options - forwarded to {@link sanitizeValue}.
 * @returns the sanitized fields record with its visible redaction list.
 */
export function sanitizeRecord(
  fields: Record<string, unknown>,
  options: { maxDepth?: number; maxItems?: number } = {},
): { fields: Record<string, unknown>; redactions: readonly string[] } {
  const result = sanitizeValue(fields, options)
  return { fields: result.value as Record<string, unknown>, redactions: result.redactions }
}

function walk(
  value: unknown,
  depth: number,
  key: string,
  redactions: string[],
  maxDepth: number,
  maxItems: number,
  ancestors: WeakSet<object>,
): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' && key !== '' && isSensitiveKey(key)) {
      redactions.push(`key "${key}" redacted (credential-bearing)`)
      return `[redacted:${key}]`
    }
    if (typeof value === 'string') {
      return scrubStringValue(value, key, redactions)
    }
    return value
  }
  if (ancestors.has(value)) {
    redactions.push(`value at "${key || '<root>'}" redacted (circular reference)`)
    return '[circular]'
  }
  if (depth >= maxDepth) {
    redactions.push(`value at "${key || '<root>'}" truncated (depth > ${maxDepth})`)
    return '[truncated:depth]'
  }
  if (key !== '' && isGeometryKey(key) && (Array.isArray(value) || isPlainObject(value))) {
    redactions.push(`key "${key}" redacted (geometry payload)`)
    return { obsRedacted: 'geometry' }
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    ancestors.add(value)
    try {
      const kept = value.slice(0, maxItems)
      if (value.length > maxItems) redactions.push(`array at "${key || '<root>'}" truncated to ${maxItems} of ${value.length} items`)
      for (const [index, entry] of kept.entries()) {
        out.push(walk(entry, depth + 1, key === '' ? String(index) : `${key}[${index}]`, redactions, maxDepth, maxItems, ancestors))
      }
      return out
    } finally {
      ancestors.delete(value)
    }
  }
  if (!isPlainObject(value)) return '[unserializable]'
  const out: Record<string, unknown> = {}
  ancestors.add(value)
  try {
    for (const [entryKey, entryValue] of Object.entries(value)) {
      if (isSensitiveKey(entryKey)) {
        redactions.push(`key "${entryKey}" redacted (credential-bearing)`)
        out[entryKey] = `[redacted:${entryKey}]`
        continue
      }
      out[entryKey] = walk(entryValue, depth + 1, entryKey, redactions, maxDepth, maxItems, ancestors)
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}

function scrubStringValue(value: string, key: string, redactions: string[]): string {
  if (isFilesystemPath(value)) {
    redactions.push(`string at "${key || '<root>'}" redacted (filesystem path)`)
    return PATH_PLACEHOLDER
  }
  let scrubbed = value
  const afterPaths = scrubbed
    .replace(INLINE_WINDOWS_PATH_PATTERN, PATH_PLACEHOLDER)
    .replace(INLINE_POSIX_PATH_PATTERN, PATH_PLACEHOLDER)
  if (afterPaths !== scrubbed) {
    redactions.push(`string at "${key || '<root>'}" redacted (filesystem path)`)
    scrubbed = afterPaths
  }
  const afterSecrets = scrubbed
    .replace(INLINE_CREDENTIAL_PATTERN, '[redacted:credential]')
    .replace(INLINE_BEARER_PATTERN, '[redacted:credential]')
    .replace(INLINE_SK_PATTERN, '[redacted:credential]')
  if (afterSecrets !== scrubbed) {
    redactions.push(`string at "${key || '<root>'}" redacted (credential)`)
    scrubbed = afterSecrets
  }
  return scrubbed
}

function isSensitiveKey(key: string): boolean {
  const folded = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  return (OBS_SENSITIVE_KEY_FRAGMENTS as readonly string[]).some(fragment =>
    folded.includes(fragment.replace(/[^a-z0-9]/g, '')),
  )
}

function isGeometryKey(key: string): boolean {
  const folded = key.toLowerCase()
  return (OBS_GEOMETRY_KEYS as readonly string[]).includes(folded)
}

function isFilesystemPath(value: string): boolean {
  return POSIX_PATH_PATTERN.test(value) || WINDOWS_PATH_PATTERN.test(value)
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value) as object | null
  return proto === Object.prototype || proto === null
}
