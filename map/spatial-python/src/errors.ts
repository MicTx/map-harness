/** Typed machine-readable failure codes and error class for `@map-harness/spatial-python`. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-readable error codes emitted by `SpatialPythonService`. */
export type SpatialPythonErrorCode =
  | 'PYTHON_DISABLED'
  | 'PYTHON_NOT_AVAILABLE'
  | 'PYTHON_PAYLOAD_TOO_LARGE'
  | 'PYTHON_TIMEOUT'
  | 'PYTHON_EXECUTION_FAILED'
  | 'PYTHON_INVALID_OUTPUT'

/** Structured failure thrown when Python worker execution is disabled, oversized, timed out, or malformed. */
export class SpatialPythonError extends HarnessError {
  /** Machine-readable failure code. */
  override readonly code: SpatialPythonErrorCode

  /**
   * Construct a coded `SpatialPythonError`.
   * @param code - stable refusal or failure code.
   * @param message - sanitized human-readable failure explanation.
   */
  constructor(code: SpatialPythonErrorCode, message: string) {
    super(`${code}: ${message}`, code)
    this.name = 'SpatialPythonError'
    this.code = code
  }
}
