/**
 * `@map-harness/spatial-python` — opt-in subprocess-isolated Python 3 GIS
 * worker (`spatialPython` Cordis service). Defaults to disabled (`enabled: false`),
 * strips all host credentials/keys from child environments, bounds stdin/stdout
 * and execution wall time, and degrades gracefully when disabled or missing Python
 * geospatial packages.
 * @module @map-harness/spatial-python
 */
export {
  SpatialPythonError,
  type SpatialPythonErrorCode,
} from './errors.ts'
export { SPATIAL_PYTHON_WORKER_SCRIPT } from './worker-script.ts'
export {
  ALLOWED_CHILD_ENV_KEYS,
  DEFAULT_PYTHON_MAX_PAYLOAD_BYTES,
  DEFAULT_PYTHON_MAX_STDOUT_BYTES,
  DEFAULT_PYTHON_TIMEOUT_MS,
  SPATIAL_PYTHON_SERVICE,
  createSpatialPythonService,
  sanitizePythonEnv,
  type SpatialPythonAvailability,
  type SpatialPythonCallOptions,
  type SpatialPythonConfig,
  type SpatialPythonOp,
  type SpatialPythonProbeResult,
  type SpatialPythonService,
} from './service.ts'
export {
  Config,
  apply,
  inject,
  name,
  type SpatialPythonPluginConfig,
} from './plugin.ts'
