/** Subprocess-isolated Python 3 GIS worker service with credential-stripped environment and hard bounds. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { tmpdir } from 'node:os'
import { SpatialPythonError } from './errors.ts'
import { SPATIAL_PYTHON_WORKER_SCRIPT } from './worker-script.ts'

/** Cordis service token providing the optional Python spatial worker runtime. */
export const SPATIAL_PYTHON_SERVICE = 'spatialPython'

/** Default per-operation execution timeout in milliseconds. */
export const DEFAULT_PYTHON_TIMEOUT_MS = 10_000

/** Default maximum serialized JSON request size sent over stdin (2 MiB). */
export const DEFAULT_PYTHON_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024

/** Default maximum UTF-8 stdout bytes captured from a Python worker (2 MiB). */
export const DEFAULT_PYTHON_MAX_STDOUT_BYTES = 2 * 1024 * 1024

/** Environment keys explicitly permitted into the isolated Python child process. */
export const ALLOWED_CHILD_ENV_KEYS = Object.freeze([
  'PATH',
  'LANG',
  'LC_ALL',
  'TMPDIR',
] as const)

/** Supported Python worker operations exposed by `SPATIAL_PYTHON_WORKER_SCRIPT`. */
export type SpatialPythonOp =
  | 'probe'
  | 'area_sq_m'
  | 'buffer_union'
  | 'moran_i'
  | 'simplify'

/** Runtime availability report emitted by `SpatialPythonService.available()`. */
export interface SpatialPythonAvailability {
  readonly enabled: boolean
  readonly available: boolean
  readonly reason: string | null
  readonly pythonVersion?: string
  readonly packages?: Readonly<Record<string, boolean>>
}

/** Diagnostic response returned by `SpatialPythonService.probe()`. */
export interface SpatialPythonProbeResult {
  readonly pythonVersion: string
  readonly packages: Readonly<Record<string, boolean>>
  readonly envKeys: readonly string[]
}

/** Validated configuration driving one `SpatialPythonService` instance. */
export interface SpatialPythonConfig {
  readonly enabled?: boolean
  readonly pythonBin?: string
  readonly timeoutMs?: number
  readonly maxPayloadBytes?: number
  readonly maxStdoutBytes?: number
  /** Ambient env snapshot used solely to construct the stripped allowlisted child env. */
  readonly ambientEnv?: NodeJS.ProcessEnv
}

/** Per-call execution overrides bounded by the service maximums. */
export interface SpatialPythonCallOptions {
  readonly timeoutMs?: number
}

/** Host-plane service running bounded Python GIS calculations in stripped subprocesses. */
export interface SpatialPythonService {
  readonly enabled: boolean
  readonly pythonBin: string
  /**
   * Report whether Python execution is enabled and reachable without throwing on missing binaries.
   * @returns availability state and optional package flags.
   */
  available(): Promise<SpatialPythonAvailability>
  /**
   * Probe Python interpreter version, installed GIS packages, and visible child env key names.
   * @returns structured probe facts.
   */
  probe(): Promise<SpatialPythonProbeResult>
  /**
   * Execute one named GIS worker operation with strict payload, stdout, and timeout bounds.
   * @param op - worker operation identifier.
   * @param payload - JSON-serializable operation input.
   * @param options - optional per-call timeout override.
   * @returns typed operation result payload.
   */
  runOp<T = Record<string, unknown>>(
    op: SpatialPythonOp,
    payload: Record<string, unknown>,
    options?: SpatialPythonCallOptions,
  ): Promise<T>
  /** Terminate all active worker child processes immediately and await process exit. */
  close(): Promise<void>
}

/**
 * Build a minimal Python child environment containing only non-secret system path and locale keys.
 * @param sourceEnv - ambient host environment snapshot.
 * @returns stripped environment record safe for child process execution.
 */
export function sanitizePythonEnv(sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const clean: Record<string, string> = {
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    TMPDIR: tmpdir(),
  }
  for (const key of ALLOWED_CHILD_ENV_KEYS) {
    const val = sourceEnv[key]
    if (typeof val === 'string' && val.length > 0) {
      clean[key] = val
    }
  }
  return clean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Create a `SpatialPythonService` enforcing credential stripping, byte limits, and SIGKILL timeout cleanup.
 * @param config - opt-in enable flag, binary path, and byte/time budgets.
 * @returns isolated `SpatialPythonService` controller.
 */
export function createSpatialPythonService(config: SpatialPythonConfig = {}): SpatialPythonService {
  const enabled = config.enabled ?? false
  const pythonBin = config.pythonBin ?? 'python3'
  const defaultTimeoutMs = config.timeoutMs ?? DEFAULT_PYTHON_TIMEOUT_MS
  const maxPayloadBytes = config.maxPayloadBytes ?? DEFAULT_PYTHON_MAX_PAYLOAD_BYTES
  const maxStdoutBytes = config.maxStdoutBytes ?? DEFAULT_PYTHON_MAX_STDOUT_BYTES
  if (!Number.isFinite(defaultTimeoutMs) || defaultTimeoutMs <= 0) {
    throw new SpatialPythonError('PYTHON_EXECUTION_FAILED', 'timeoutMs must be a positive finite number')
  }
  if (!Number.isFinite(maxPayloadBytes) || maxPayloadBytes <= 0) {
    throw new SpatialPythonError('PYTHON_EXECUTION_FAILED', 'maxPayloadBytes must be a positive finite number')
  }
  if (!Number.isFinite(maxStdoutBytes) || maxStdoutBytes <= 0) {
    throw new SpatialPythonError('PYTHON_EXECUTION_FAILED', 'maxStdoutBytes must be a positive finite number')
  }
  const ambientEnv = config.ambientEnv ?? process.env
  let closed = false
  const activeChildren = new Map<ChildProcessWithoutNullStreams, { readonly exitPromise: Promise<void>; readonly forceKill: () => void }>()

  const runOp = async <T = Record<string, unknown>>(
    op: SpatialPythonOp,
    payload: Record<string, unknown>,
    options?: SpatialPythonCallOptions,
  ): Promise<T> => {
    if (closed) {
      throw new SpatialPythonError('PYTHON_EXECUTION_FAILED', 'spatialPython service is closed')
    }
    if (!enabled) {
      throw new SpatialPythonError('PYTHON_DISABLED', 'spatialPython is disabled; set enabled: true to allow Python subprocess execution')
    }
    if (pythonBin.trim().length === 0) {
      throw new SpatialPythonError('PYTHON_NOT_AVAILABLE', 'pythonBin must be a non-empty binary path')
    }
    if (options?.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new SpatialPythonError('PYTHON_EXECUTION_FAILED', 'timeoutMs must be a positive finite number')
    }
    let serialized: string
    try {
      serialized = JSON.stringify({ op, payload })
    } catch (serializeError: unknown) {
      const message = serializeError instanceof Error ? serializeError.message : String(serializeError)
      throw new SpatialPythonError('PYTHON_EXECUTION_FAILED', `failed to serialize request payload: ${message}`)
    }
    const byteLength = Buffer.byteLength(serialized, 'utf8')
    if (byteLength > maxPayloadBytes) {
      throw new SpatialPythonError(
        'PYTHON_PAYLOAD_TOO_LARGE',
        `request payload (${byteLength} bytes) exceeds limit (${maxPayloadBytes} bytes)`,
      )
    }
    const timeoutMs = Math.max(50, Math.min(defaultTimeoutMs, options?.timeoutMs ?? defaultTimeoutMs))

    return await new Promise<T>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams
      try {
        child = spawn(pythonBin, ['-I', '-c', SPATIAL_PYTHON_WORKER_SCRIPT], {
          env: sanitizePythonEnv(ambientEnv),
          cwd: tmpdir(),
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      } catch (spawnError: unknown) {
        const message = spawnError instanceof Error ? spawnError.message : String(spawnError)
        reject(new SpatialPythonError('PYTHON_NOT_AVAILABLE', `failed to launch ${pythonBin}: ${message}`))
        return
      }

      let resolveExit!: () => void
      const exitPromise = new Promise<void>(resolveExitFn => {
        resolveExit = resolveExitFn
      })
      let settled = false
      let exited = false
      let killTimer: ReturnType<typeof setTimeout> | undefined
      let totalStdoutBytes = 0
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []
      let totalStderrBytes = 0

      const markExited = (): void => {
        if (exited) return
        exited = true
        if (killTimer !== undefined) {
          clearTimeout(killTimer)
          killTimer = undefined
        }
        activeChildren.delete(child)
        resolveExit()
      }

      const finish = (err: SpatialPythonError | null, result?: T): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err !== null) reject(err)
        else resolve(result as T)
      }

      const forceKill = (): void => {
        if (killTimer !== undefined) {
          clearTimeout(killTimer)
          killTimer = undefined
        }
        try {
          child.kill('SIGKILL')
        } catch (_killError: unknown) {
          // process already exited cleanly
        }
        finish(new SpatialPythonError('PYTHON_EXECUTION_FAILED', 'Python worker terminated by service close'))
      }

      activeChildren.set(child, { exitPromise, forceKill })

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch (_termError: unknown) {
          // process already exited cleanly
        }
        killTimer = setTimeout(() => {
          killTimer = undefined
          try {
            child.kill('SIGKILL')
          } catch (_killError: unknown) {
            // process already exited cleanly
          }
        }, 100)
        killTimer.unref()
        finish(new SpatialPythonError('PYTHON_TIMEOUT', `Python worker exceeded ${timeoutMs}ms timeout`))
      }, timeoutMs)

      child.on('error', err => {
        if (child.pid === undefined) markExited()
        const errno = (err as NodeJS.ErrnoException).code
        if (errno === 'ENOENT' || errno === 'EACCES') {
          finish(new SpatialPythonError('PYTHON_NOT_AVAILABLE', `Python binary "${pythonBin}" unavailable (${errno})`))
          return
        }
        finish(new SpatialPythonError('PYTHON_EXECUTION_FAILED', err.message))
      })

      child.stdout.on('data', (chunk: Buffer) => {
        totalStdoutBytes += chunk.length
        if (totalStdoutBytes > maxStdoutBytes) {
          try {
            child.kill('SIGKILL')
          } catch (_killError: unknown) {
            // child may have closed simultaneously
          }
          finish(new SpatialPythonError('PYTHON_INVALID_OUTPUT', `Python stdout exceeded ${maxStdoutBytes} bytes`))
          return
        }
        stdoutChunks.push(chunk)
      })

      child.stderr.on('data', (chunk: Buffer) => {
        totalStderrBytes += chunk.length
        if (totalStderrBytes <= 16_384) {
          stderrChunks.push(chunk)
        }
      })

      child.on('close', code => {
        markExited()
        if (settled) return
        const rawOut = Buffer.concat(stdoutChunks).toString('utf8').trim()
        const rawErr = Buffer.concat(stderrChunks).toString('utf8').trim()
        let parsed: unknown
        try {
          parsed = rawOut.length > 0 ? JSON.parse(rawOut) : null
        } catch (parseError: unknown) {
          const reason = parseError instanceof Error ? parseError.message : String(parseError)
          finish(
            new SpatialPythonError(
              'PYTHON_INVALID_OUTPUT',
              `Python worker produced invalid JSON (exit ${code ?? 'null'}, ${reason}): ${rawErr || rawOut.slice(0, 200)}`,
            ),
          )
          return
        }
        if (!isRecord(parsed)) {
          finish(new SpatialPythonError('PYTHON_INVALID_OUTPUT', `Python worker response is not a JSON object (exit ${code ?? 'null'})`))
          return
        }
        if (parsed.ok === true && 'result' in parsed) {
          finish(null, parsed.result as T)
          return
        }
        const errMsg = typeof parsed.error === 'string' ? parsed.error : (rawErr || `exit ${code ?? 'null'}`)
        finish(new SpatialPythonError('PYTHON_EXECUTION_FAILED', errMsg))
      })

      child.stdin.on('error', () => {
        // EPIPE handled on process exit/error
      })
      child.stdin.end(serialized)
    })
  }

  const probe = (): Promise<SpatialPythonProbeResult> => runOp<SpatialPythonProbeResult>('probe', {})

  const available = async (): Promise<SpatialPythonAvailability> => {
    if (!enabled) {
      return { enabled: false, available: false, reason: 'disabled' }
    }
    try {
      const info = await probe()
      return {
        enabled: true,
        available: true,
        reason: null,
        pythonVersion: info.pythonVersion,
        packages: info.packages,
      }
    } catch (error: unknown) {
      const reason = error instanceof SpatialPythonError ? error.code : 'PYTHON_NOT_AVAILABLE'
      return { enabled: true, available: false, reason }
    }
  }

  const close = async (): Promise<void> => {
    closed = true
    const entries = [...activeChildren.values()]
    for (const entry of entries) {
      entry.forceKill()
    }
    await Promise.allSettled(entries.map(entry => entry.exitPromise))
  }

  return {
    enabled,
    pythonBin,
    available,
    probe,
    runOp,
    close,
  }
}
