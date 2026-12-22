/**
 * Host-side LBS keyring service: selects one configured key per vendor under
 * the vendor's mode, resolves its secret through the credentials seam, and
 * persists value-free selection health back to the settings namespace.
 *
 * Secret values never enter a status record, a settings document, an error or
 * a log. Failures are reported as classified outcome codes only.
 *
 * @module @map-harness/lbs-keyring/service
 */

import {
  LBS_MAX_KEYS_PER_VENDOR,
  normalizeDocument, poolOf, type LbsKeyOutcome, type LbsKeySelection,
  type LbsPoolDocument, type LbsVendorId, type LbsVendorPool,
} from './contract.ts'
import { reportOutcome, selectSlot } from './policy.ts'

/** Narrow settings-document face the service needs. */
export interface LbsKeyringSettings {
  /** @returns the current pool document projected from the settings namespace. */
  read(): unknown
  /** Persist a new pool document section. */
  write(vendors: Readonly<Partial<Record<LbsVendorId, LbsVendorPool>>>): Promise<void>
}

/** Narrow credentials seam face the service needs. */
export interface LbsKeyringCredentials {
  /** @returns the non-empty value for one reference, or undefined when absent. */
  resolve(ref: string): Promise<string | undefined>
  /** @returns whether each reference is configured. */
  describe(refs: readonly string[]): Promise<Readonly<Record<string, { configured: boolean }>>>
}

/** Injectable clock and rand for deterministic behavior. */
export interface LbsKeyringClock {
  /** @returns epoch milliseconds. */
  now(): number
  /** @returns a uniform random value in `[0, 1)`. */
  random(): number
}

/** Dependencies owned by the plugin's `apply`. */
export interface LbsKeyringDeps {
  readonly settings: LbsKeyringSettings
  readonly credentials: LbsKeyringCredentials
  readonly clock: LbsKeyringClock
  /** Multiplier (or live getter) applied to the outcome cooldowns. */
  readonly cooldownScale: number | (() => number)
}

/** One classified outcome from a consumer. */
export interface LbsOutcomeReport {
  readonly vendorId: LbsVendorId
  readonly slotId: string
  readonly outcome: LbsKeyOutcome
}

/** Capability seam face consumed by the three LBS credential consumers. */
export interface LbsKeyringService {
  /**
   * Select one configured key for a vendor under its usage mode.
   * @param vendorId - vendor whose key should serve the next operation.
   * @param purpose - Catalog reads resolve a key without writing settings during plugin activation.
   * @returns the selected slot and resolved secret, or undefined when none can serve.
   */
  select(vendorId: LbsVendorId, purpose?: 'catalog' | 'request'): Promise<LbsKeySelection | undefined>
  /**
   * Record the classified outcome for one selected slot.
   * @param report - classified outcome for one selected slot.
   * @returns resolves once the updated vendor pool is persisted.
   */
  report(report: LbsOutcomeReport): Promise<void>
  /** @returns the current normalized pool document. */
  document(): LbsPoolDocument
}

/**
 * Build the keyring service over the injected settings and credentials faces.
 * @param deps - the plugin-owned dependencies.
 * @returns the service face consumers resolve through `ctx.get('lbsKeyring')`.
 */
export function createLbsKeyring(deps: LbsKeyringDeps): LbsKeyringService {
  const queues = new Map<LbsVendorId, Promise<void>>()
  const pendingSelections = new Map<string, number>()

  /** Serialize async read-modify-write cycles per vendor to prevent lost updates. */
  function serialize<T>(vendorId: LbsVendorId, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(vendorId) ?? Promise.resolve()
    const result = previous.then(task, task)
    const tail = result.then(() => undefined, () => undefined).finally(() => {
      if (queues.get(vendorId) === tail) queues.delete(vendorId)
    })
    queues.set(vendorId, tail)
    return result
  }

  /** Read and validate at the durable boundary on every operation. */
  function document(): LbsPoolDocument {
    return normalizeDocument(deps.settings.read())
  }

  /** Persist one vendor section without restating the whole document. */
  async function writeVendor(vendorId: LbsVendorId, pool: LbsVendorPool): Promise<void> {
    await deps.settings.write({ [vendorId]: pool })
  }

  return {
    document,
    select(vendorId, purpose = 'request') {
      const resolve = async (): Promise<LbsKeySelection | undefined> => {
        let pool = poolOf(document(), vendorId)
        const refs = pool.slots.map(slot => slot.ref)
        const described = refs.length > 0 ? await deps.credentials.describe(refs) : {}
        const describedRefs = new Set(refs)
        const configured = new Set(refs.filter(ref => described[ref]?.configured === true))
        pool = poolOf(document(), vendorId)
        const maxAttempts = LBS_MAX_KEYS_PER_VENDOR * 2
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          const unseenRefs = pool.slots.map(slot => slot.ref).filter(ref => !describedRefs.has(ref))
          if (unseenRefs.length > 0) {
            const more = await deps.credentials.describe(unseenRefs)
            for (const ref of unseenRefs) {
              describedRefs.add(ref)
              if (more[ref]?.configured === true) configured.add(ref)
            }
            pool = poolOf(document(), vendorId)
          }
          const choice = selectSlot({
            pool,
            configured,
            now: deps.clock.now(),
            rng: () => deps.clock.random(),
          })
          if (choice === undefined) return undefined
          const value = await deps.credentials.resolve(choice.slot.ref)
          if (value === undefined) {
            configured.delete(choice.slot.ref)
            pool = poolOf(document(), vendorId)
            continue
          }
          const commitNow = deps.clock.now()
          const latest = poolOf(document(), vendorId)
          const latestSlot = latest.slots.find(slot => slot.id === choice.slot.id)
          const latestHealth = latest.health[choice.slot.id]
          if (
            latestSlot === undefined
            || !latestSlot.enabled
            || latestSlot.ref !== choice.slot.ref
            || (latestHealth?.cooldownUntil !== undefined && latestHealth.cooldownUntil > commitNow)
          ) {
            pool = latest
            continue
          }
          const latestIndex = latest.slots.indexOf(latestSlot)
          const nextCursor = latest.mode === 'priority' ? 0 : (latestIndex + 1) % Math.max(latest.slots.length, 1)
          const selection = { vendorId, slot: latestSlot, value, nextCursor }
          if (purpose === 'catalog') return selection
          const updated: LbsVendorPool = {
            ...latest,
            cursor: nextCursor,
            health: {
              ...latest.health,
              [latestSlot.id]: {
                lastOutcome: latestHealth?.lastOutcome,
                cooldownUntil: latestHealth?.cooldownUntil,
                useCount: (latestHealth?.useCount ?? 0) + 1,
                lastUsedAt: commitNow,
              },
            },
          }
          await writeVendor(vendorId, updated)
          const key = `${vendorId}:${latestSlot.id}`
          pendingSelections.set(key, (pendingSelections.get(key) ?? 0) + 1)
          return selection
        }
        return undefined
      }
      // Catalog activation can run inside the settings reload of an outstanding request.
      return purpose === 'catalog' ? resolve() : serialize(vendorId, resolve)
    },
    report(report) {
      return serialize(report.vendorId, async () => {
        const current = document()
        const pool = poolOf(current, report.vendorId)
        const key = `${report.vendorId}:${report.slotId}`
        const pending = pendingSelections.get(key) ?? 0
        const countUse = pending === 0
        if (pending > 1) pendingSelections.set(key, pending - 1)
        else if (pending === 1) pendingSelections.delete(key)
        if (!pool.slots.some(slot => slot.id === report.slotId)) return
        const scale = typeof deps.cooldownScale === 'function' ? deps.cooldownScale() : deps.cooldownScale
        const updated = reportOutcome(pool, report.slotId, report.outcome, deps.clock.now(), scale, { countUse })
        await writeVendor(report.vendorId, updated)
      })
    },
  }
}
