/**
 * Host Cordis plugin for `@map-harness/spatial-perf`: maintains per-session
 * {@link PerfBudgetLedger} instances and exposes pre-commit admission checks
 * (`admitOperation`, `commitSpend`, `checkScaleBudget`) under `ctx.spatialPerf`.
 *
 * @module @map-harness/spatial-perf/plugin
 */
import {
  PERF_DEPLOYMENT_BUDGETS,
  validatePerfBudgets,
  type PerfHardBudgets,
} from './contract.ts'
import {
  PerfBudgetLedger,
  PerfBudgetRefusal,
  type PerfAdmission,
  type PerfSpend,
} from './budgets.ts'

/** Cordis service identifier for runtime admission budgets. */
export const SPATIAL_PERF_SERVICE = 'spatialPerf'

/** Function-plugin name registered under the Cordis Loader. */
export const name = '@map-harness/spatial-perf'

/** Required host services: none — budget ledgers are host-local. */
export const inject: string[] = []

/** Optional deployment overrides for `@map-harness/spatial-perf` hard budgets. */
export interface SpatialPerfPluginConfig {
  /** Override any subset of {@link PerfHardBudgets}; invalid bounds fail load loudly. */
  readonly budgets?: Partial<PerfHardBudgets>
}

/** Structural host context subset accepted without requiring `@deepseek-ai/cordis`. */
export interface PerfHostContext {
  readonly reflect: {
    provide(name: string, value: unknown): (() => void) | (() => Promise<void>)
  }
  effect(callback: () => (() => void) | void, label?: string): void
}

/** Pre-commit scale request shape verified by {@link SpatialPerfService.checkScaleBudget}. */
export interface ScaleBudgetCheckInput {
  /** Planned row count to ingest or scan in one operation. */
  readonly scanRows?: number
  /** Planned byte footprint of a payload or display product. */
  readonly displayBytes?: number
  /** Planned wall-clock budget in milliseconds, if constrained. */
  readonly timeMs?: number
}

/** Live service face provided under `ctx.spatialPerf`. */
export interface SpatialPerfService {
  /** Frozen effective hard budgets enforced by this instance. */
  readonly budgets: PerfHardBudgets
  /** Check one spend proposal for a session without mutating cumulative counters. */
  checkAdmission(sessionId: string, spend: PerfSpend): PerfAdmission
  /** Check admission and accumulate spend atomically when admitted. */
  commitSpend(sessionId: string, spend: PerfSpend): PerfAdmission
  /** Check admission and throw {@link PerfBudgetRefusal} if refused. */
  admitOrThrow(sessionId: string, spend: PerfSpend): PerfAdmission & { readonly status: 'admitted' }
  /** Validate a single-operation scale scan/ingest request against hard scan/display ceilings. */
  checkScaleBudget(input: ScaleBudgetCheckInput): PerfAdmission
  /** Read accumulated cumulative spend for one session. */
  accumulatedFor(sessionId: string): Required<PerfSpend>
}

function resolveBudgets(config: SpatialPerfPluginConfig = {}): PerfHardBudgets {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new TypeError('spatial-perf config must be a plain object')
  }
  const merged: PerfHardBudgets = {
    ...PERF_DEPLOYMENT_BUDGETS,
    ...(config.budgets ?? {}),
  }
  const issues = validatePerfBudgets(merged)
  if (issues.length > 0) {
    throw new RangeError(`spatial-perf config invalid: ${issues.map(issue => issue.message).join('; ')}`)
  }
  return Object.freeze(merged)
}

/**
 * Construct a standalone {@link SpatialPerfService} enforcing explicit pre-commit
 * hard budgets per session.
 * @param config - optional budget overrides validated upfront.
 * @returns initialized perf budget service.
 */
export function createSpatialPerfService(
  config: SpatialPerfPluginConfig = {},
): SpatialPerfService {
  const budgets = resolveBudgets(config)
  const ledgers = new Map<string, PerfBudgetLedger>()

  const ledgerFor = (sessionId: string): PerfBudgetLedger => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new TypeError('sessionId must be a non-empty string for budget admission')
    }
    let ledger = ledgers.get(sessionId)
    if (ledger === undefined) {
      ledger = new PerfBudgetLedger(budgets)
      ledgers.set(sessionId, ledger)
    }
    return ledger
  }

  return {
    budgets,
    checkAdmission: (sessionId, spend) => ledgerFor(sessionId).admissionFor(spend),
    commitSpend(sessionId, spend) {
      const ledger = ledgerFor(sessionId)
      const admission = ledger.admissionFor(spend)
      if (admission.status === 'admitted') ledger.apply(spend)
      return admission
    },
    admitOrThrow: (sessionId, spend) => ledgerFor(sessionId).admitOrThrow(spend),
    checkScaleBudget(input) {
      return new PerfBudgetLedger(budgets).admissionFor({
        ...(input.scanRows === undefined ? {} : { scanRows: input.scanRows }),
        ...(input.displayBytes === undefined ? {} : { displayBytes: input.displayBytes }),
        ...(input.timeMs === undefined ? {} : { timeMs: input.timeMs }),
      })
    },
    accumulatedFor: sessionId => ledgerFor(sessionId).accumulated,
  }
}

export { PerfBudgetRefusal }

/**
 * Host plugin body: validates configured budgets and provides `spatialPerf` on
 * the Cordis root context.
 * @param ctx - host context receiving the service.
 * @param config - optional validated budget configuration.
 * @returns initialized perf budget service.
 */
export function apply(
  ctx: PerfHostContext,
  config: SpatialPerfPluginConfig = {},
): SpatialPerfService {
  const service = createSpatialPerfService(config)
  ctx.effect(() => {
    const unprovide = ctx.reflect.provide(SPATIAL_PERF_SERVICE, service)
    return () => {
      void unprovide()
    }
  }, '@map-harness/spatial-perf: service')
  return service
}
