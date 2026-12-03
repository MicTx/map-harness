/**
 * Incremental FeatureCollection scanner: extracts complete feature objects
 * from successive byte chunks with bounded memory (one feature's text at a
 * time), so classification and aggregation can cover resources larger than
 * the single-read limit without holding the whole file. The scan is exact —
 * every feature is visited once, in file order; sampling must never replace
 * it (design §10.4: computations must not misuse display samples).
 *
 * The scanner trusts the store's admission: registered collections already
 * passed format validation, so malformed bytes terminate the scan with a
 * named error instead of a best-effort recovery.
 *
 * @module @map-harness/spatial-viz/stream
 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** The scanner's refusal codes. */
export type StreamScanError =
  | 'invalid-collection-shape'
  | 'truncated-collection'
  | 'invalid-feature-json'
  | 'stream-byte-limit-exceeded'

/** Named scan failure; `message` names the position family, never file contents. */
export class StreamScanFailure extends HarnessError {
  /** Machine-readable refusal code. */
  override readonly code: StreamScanError

  /**
   * @param code - the refusal code callers branch on.
   * @param message - operator-facing position or cause description.
   */
  constructor(code: StreamScanError, message: string) {
    super(message, code)
    this.name = 'StreamScanFailure'
    this.code = code
  }
}

/** Scan limits: the total byte ceiling is the streaming path's protocol constant. */
export interface ScanLimits {
  readonly maxBytes: number
}

/** One parsed feature object as delivered to the visitor. */
export type ScannedFeature = Record<string, unknown>

const HEADER_WINDOW = 64 * 1024

type HeaderState =
  | 'before-root'
  | 'obj-key-or-end'
  | 'obj-key'
  | 'read-key'
  | 'obj-colon'
  | 'obj-value-start'
  | 'read-type-string'
  | 'skip-string'
  | 'skip-composite'
  | 'skip-primitive'
  | 'obj-comma-or-end'

function isJsonWhitespace(char: string): boolean {
  return char === ' ' || char === '\n' || char === '\r' || char === '\t'
}

function isPrimitiveStart(char: string): boolean {
  return char === '-' || (char >= '0' && char <= '9') || char === 't' || char === 'f' || char === 'n'
}

/**
 * Scan a FeatureCollection byte stream feature by feature. Header shape
 * (`"type": "FeatureCollection"` and the `"features"` array) is validated
 * inside a bounded window; each feature object is then extracted with a
 * string-aware brace-depth pass, parsed, and delivered in file order.
 * @param chunks - successive content chunks (UTF-8 JSON).
 * @param visit - per-feature callback; throwing from it aborts the scan and
 *   propagates unchanged.
 * @param limits - the total byte ceiling.
 * @returns the number of features visited.
 * @throws {StreamScanFailure} `invalid-collection-shape` when the bounded
 *   header window does not declare a FeatureCollection's features array;
 *   `stream-byte-limit-exceeded` past `limits.maxBytes`;
 *   `invalid-feature-json` for an unparseable feature object;
 *   `truncated-collection` when EOF arrives before the features array closes.
 */
export function scanFeatureCollectionChunks(
  chunks: Iterable<Uint8Array>,
  visit: (feature: ScannedFeature) => void,
  limits: ScanLimits,
): number {
  const scanner = createFeatureCollectionScanner(limits, visit)
  for (const chunk of chunks) {
    scanner.push(chunk)
  }
  return scanner.end()
}

/**
 * Create one stateful scanner for chunk-at-a-time feeding — the streaming
 * consumer's form: a single scanner instance receives every chunk so features
 * spanning chunk boundaries are extracted exactly once, with feature text
 * the only buffered state.
 * @param limits - the total byte ceiling.
 * @param visit - per-feature callback; throwing from it aborts the scan and
 *   propagates unchanged.
 * @returns the push/end handle.
 */
export function createFeatureCollectionScanner(
  limits: ScanLimits,
  visit: (feature: ScannedFeature) => void,
): { push: (chunk: Uint8Array) => void; end: () => number } {
  const state = new ScannerState(limits, visit)
  return {
    push: chunk => state.feed(chunk),
    end: () => state.finish(),
  }
}

function assertNeverHeaderState(state: never): never {
  throw new StreamScanFailure('invalid-collection-shape', `unexpected header state: ${String(state)}`)
}

function parseJsonToken(slice: string): unknown {
  try {
    return JSON.parse(slice)
  } catch {
    throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
  }
}

class ScannerState {
  private readonly limits: ScanLimits
  private readonly visit: (feature: ScannedFeature) => void
  private readonly decoder = new TextDecoder('utf-8', { fatal: false })
  private text = ''
  private totalBytes = 0
  private phase: 'header' | 'features' | 'done' = 'header'
  private featureCount = 0
  private headerIndex = 0
  private headerState: HeaderState = 'before-root'
  private tokenStart = 0
  private escaped = false
  private currentKey = ''
  private skipStack: ('{' | '[')[] = []
  private skipInString = false
  private skipEscaped = false
  private hasFeatureCollectionType = false
  private featuresBracketAt = -1

  /**
   * @param limits - byte ceiling enforced on incoming chunks.
   * @param visit - callback invoked with each parsed feature object.
   */
  constructor(limits: ScanLimits, visit: (feature: ScannedFeature) => void) {
    this.limits = limits
    this.visit = visit
  }

  /** Feed one chunk; header-phase text stays capped, feature-phase text is trimmed as consumed. */
  feed(chunk: Uint8Array): void {
    this.totalBytes += chunk.byteLength
    if (this.totalBytes > this.limits.maxBytes) {
      throw new StreamScanFailure('stream-byte-limit-exceeded', `the stream exceeded the ${String(this.limits.maxBytes)} byte scan limit`)
    }
    if (this.phase === 'done') return
    this.text += this.decoder.decode(chunk, { stream: true })
    if (this.phase === 'header') {
      this.scanHeader()
    }
    if (this.phase === 'features') {
      this.scanFeatures()
    }
  }

  /** Close the stream: a valid header must have opened, and the array closed cleanly. */
  finish(): number {
    if (this.phase !== 'done') {
      this.text += this.decoder.decode()
    }
    if (this.phase === 'header') {
      this.scanHeader()
      if (this.phase === 'header') {
        throw new StreamScanFailure('invalid-collection-shape', 'the stream ended without a FeatureCollection features array')
      }
    }
    if (this.phase === 'features') this.scanFeatures()
    if (this.phase !== 'done') {
      throw new StreamScanFailure('truncated-collection', 'the byte stream ended before the features array closed')
    }
    return this.featureCount
  }

  /** Incrementally scan top-level JSON keys in the bounded header window in O(N) time. */
  private scanHeader(): void {
    for (; this.headerIndex < this.text.length; this.headerIndex += 1) {
      const i = this.headerIndex
      if (i >= HEADER_WINDOW) {
        throw new StreamScanFailure(
          'invalid-collection-shape',
          this.hasFeatureCollectionType
            ? 'the header window does not declare a features array'
            : 'the header window does not declare a FeatureCollection',
        )
      }
      const char = this.text[i]!
      switch (this.headerState) {
        case 'before-root':
          if (isJsonWhitespace(char)) break
          if (char !== '{') {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window does not start with a JSON object')
          }
          this.headerState = 'obj-key-or-end'
          break
        case 'obj-key-or-end':
          if (isJsonWhitespace(char)) break
          if (char === '}') {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window does not declare a FeatureCollection')
          }
          if (char !== '"') {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
          }
          this.tokenStart = i
          this.escaped = false
          this.headerState = 'read-key'
          break
        case 'obj-key':
          if (isJsonWhitespace(char)) break
          if (char !== '"') {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
          }
          this.tokenStart = i
          this.escaped = false
          this.headerState = 'read-key'
          break
        case 'read-key':
          if (this.escaped) {
            this.escaped = false
          } else if (char === '\\') {
            this.escaped = true
          } else if (char === '"') {
            const parsedKey = parseJsonToken(this.text.slice(this.tokenStart, i + 1))
            if (typeof parsedKey !== 'string') {
              throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
            }
            this.currentKey = parsedKey
            this.headerState = 'obj-colon'
          }
          break
        case 'obj-colon':
          if (isJsonWhitespace(char)) break
          if (char !== ':') {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
          }
          this.headerState = 'obj-value-start'
          break
        case 'obj-value-start':
          if (isJsonWhitespace(char)) break
          if (this.currentKey === 'type') {
            if (char !== '"') {
              throw new StreamScanFailure('invalid-collection-shape', 'the header window does not declare a FeatureCollection')
            }
            this.tokenStart = i
            this.escaped = false
            this.headerState = 'read-type-string'
          } else if (this.currentKey === 'features') {
            if (char !== '[') {
              throw new StreamScanFailure('invalid-collection-shape', 'the features key carries no array')
            }
            if (this.featuresBracketAt >= 0) {
              throw new StreamScanFailure('invalid-collection-shape', 'the header window declares duplicate features arrays')
            }
            this.featuresBracketAt = i
            if (this.hasFeatureCollectionType) {
              this.text = this.text.slice(this.featuresBracketAt + 1)
              this.phase = 'features'
              return
            }
            this.skipStack = ['[']
            this.skipInString = false
            this.skipEscaped = false
            this.headerState = 'skip-composite'
          } else if (char === '"') {
            this.escaped = false
            this.headerState = 'skip-string'
          } else if (char === '{' || char === '[') {
            this.skipStack = [char]
            this.skipInString = false
            this.skipEscaped = false
            this.headerState = 'skip-composite'
          } else if (isPrimitiveStart(char)) {
            this.tokenStart = i
            this.headerState = 'skip-primitive'
          } else {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
          }
          break
        case 'read-type-string':
          if (this.escaped) {
            this.escaped = false
          } else if (char === '\\') {
            this.escaped = true
          } else if (char === '"') {
            const parsedType = parseJsonToken(this.text.slice(this.tokenStart, i + 1))
            if (parsedType !== 'FeatureCollection') {
              throw new StreamScanFailure('invalid-collection-shape', 'the header window does not declare a FeatureCollection')
            }
            this.hasFeatureCollectionType = true
            if (this.featuresBracketAt >= 0) {
              this.text = this.text.slice(this.featuresBracketAt + 1)
              this.phase = 'features'
              return
            }
            this.headerState = 'obj-comma-or-end'
          }
          break
        case 'skip-string':
          if (this.escaped) {
            this.escaped = false
          } else if (char === '\\') {
            this.escaped = true
          } else if (char === '"') {
            this.headerState = 'obj-comma-or-end'
          }
          break
        case 'skip-composite':
          if (this.skipInString) {
            if (this.skipEscaped) {
              this.skipEscaped = false
            } else if (char === '\\') {
              this.skipEscaped = true
            } else if (char === '"') {
              this.skipInString = false
            }
          } else if (char === '"') {
            this.skipInString = true
          } else if (char === '{' || char === '[') {
            this.skipStack.push(char)
          } else if (char === '}' || char === ']') {
            const open = this.skipStack.pop()
            if ((char === '}' && open !== '{') || (char === ']' && open !== '[')) {
              throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
            }
            if (this.skipStack.length === 0) {
              this.headerState = 'obj-comma-or-end'
            }
          }
          break
        case 'skip-primitive':
          if (isJsonWhitespace(char)) {
            parseJsonToken(this.text.slice(this.tokenStart, i))
            this.headerState = 'obj-comma-or-end'
          } else if (char === ',') {
            parseJsonToken(this.text.slice(this.tokenStart, i))
            this.headerState = 'obj-key'
          } else if (char === '}') {
            parseJsonToken(this.text.slice(this.tokenStart, i))
            throw new StreamScanFailure('invalid-collection-shape', 'the header window does not declare a FeatureCollection')
          }
          break
        case 'obj-comma-or-end':
          if (isJsonWhitespace(char)) break
          if (char === ',') {
            this.headerState = 'obj-key'
          } else if (char === '}') {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window does not declare a FeatureCollection')
          } else {
            throw new StreamScanFailure('invalid-collection-shape', 'the header window contains malformed JSON')
          }
          break
        default:
          assertNeverHeaderState(this.headerState)
      }
    }
  }

  /** Extract and deliver complete feature objects from the buffered text. */
  private scanFeatures(): void {
    for (;;) {
      this.text = skipSeparators(this.text)
      if (this.phase === 'done') return
      if (this.text.length === 0) return
      const first = this.text[0]
      if (first === ']') {
        this.text = ''
        this.phase = 'done'
        return
      }
      if (first !== '{') {
        throw new StreamScanFailure('invalid-feature-json', `feature ${String(this.featureCount)} is not a JSON object`)
      }
      const end = balancedObjectEnd(this.text)
      if (end < 0) return
      const featureText = this.text.slice(0, end + 1)
      this.text = this.text.slice(end + 1)
      let parsed: unknown
      try {
        parsed = JSON.parse(featureText)
      } catch {
        throw new StreamScanFailure('invalid-feature-json', `feature ${String(this.featureCount)} is not parseable JSON`)
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new StreamScanFailure('invalid-feature-json', `feature ${String(this.featureCount)} is not a JSON object`)
      }
      this.featureCount += 1
      this.visit(parsed as ScannedFeature)
    }
  }
}

/** Skip whitespace and the commas that separate array elements. */
function skipSeparators(text: string): string {
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === ',') {
      index += 1
      continue
    }
    if (char !== ' ' && char !== '\n' && char !== '\r' && char !== '\t') break
    index += 1
  }
  return index === 0 ? text : text.slice(index)
}

/**
 * Find the index of the brace that closes the object opening at position 0,
 * honoring string literals and escapes; -1 when the buffered text does not
 * yet hold the complete object.
 */
function balancedObjectEnd(text: string): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}
