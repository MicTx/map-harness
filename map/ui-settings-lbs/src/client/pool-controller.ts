/**
 * LBS settings section controller: owns the settings namespace subscription,
 * staged secret drafts, structural pool edits and the value-free credential
 * descriptions. Secrets cross only through `credentials.set/unset` and are
 * never read back into a draft.
 *
 * @module @map-harness/ui-settings-lbs/client/pool-controller
 */

import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormActions } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  LBS_KEYRING_NS, LBS_VENDOR_IDS, normalizeDocument, poolOf,
  type LbsKeyMode, type LbsPoolDocument, type LbsVendorId,
} from '@map-harness/lbs-keyring/contract'
import {
  applyPoolEdit, legacyRefs, projectPoolState, refsOf, vendorOp,
  type LbsCredentialInfo, type LbsPoolEdit, type LbsPoolState,
} from './pool-model.ts'

/** Narrow Remote credentials face the controller uses. */
export interface LbsCredentialsRemote {
  /**
   * Describe configured and writable state for one batch of references.
   * @param refs - references to describe.
   * @returns value-free description map or remote error.
   */
  describe(refs: string[]): Promise<
    | { ok: true; value: Readonly<Record<string, { configured: boolean; writable: boolean }>> }
    | { ok: false; error: unknown }
  >
  /**
   * Store a secret under a credential reference.
   * @param ref - reference to store under.
   * @param value - non-empty secret.
   * @returns remote acknowledgement.
   */
  set(ref: string, value: string): Promise<unknown>
  /**
   * Remove a stored secret for one reference.
   * @param ref - reference to remove.
   * @returns remote acknowledgement.
   */
  unset(ref: string): Promise<unknown>
}

/** Narrow config form face; `ConfigForm<T>` satisfies it. */
export interface LbsConfigForm {
  /** @returns the current namespace snapshot. */
  getSnapshot(): {
    status: 'loading' | 'ready' | 'unavailable'
    value: unknown
    writable: boolean
    revision: number | undefined
  }
  /**
   * Subscribe to snapshot updates.
   * @param listener - snapshot change callback.
   * @returns unsubscribe callback.
   */
  subscribe(listener: () => void): () => void
  /**
   * Mutate the namespace document with optional CAS revision fence.
   * @param ops - path operations.
   * @param expectedRevision - optional fence.
   * @returns true when the Host accepted the mutation.
   */
  mutate(ops: readonly unknown[], expectedRevision?: number): Promise<boolean>
}

/** Extra context inputs beyond the two remote faces. */
export interface LbsPoolControllerContext {
  readonly remote: { credentials: LbsCredentialsRemote }
  readonly configForms: { get(ns: string): LbsConfigForm }
  /**
   * Forwarded settings and credential invalidation subscription.
   * @param event - forwarded event name.
   * @param listener - event handler.
   * @returns unsubscribe callback.
   */
  readonly $on?: (event: string, listener: (payload: unknown) => void) => () => void
  /** @returns epoch milliseconds. */
  readonly now?: () => number
}

/** One editor card's staged writes, committed together on Apply. */
export interface LbsCardCommit {
  /** Vendor the card edits. */
  readonly vendorId: LbsVendorId
  /** Staged secret per existing slot id; blank values are ignored. */
  readonly keys: Readonly<Record<string, string>>
  /** Optional new key text; a slot is appended before the value is stored. */
  readonly newKey?: string | undefined
  /** Usage mode to commit when it differs from the stored mode. */
  readonly mode?: LbsKeyMode | undefined
}

/** Result of one card Apply. */
export interface LbsCardResult {
  /** Slot ids (or `new`) whose credential write failed. */
  readonly failed: readonly string[]
}

/** The registration-side face the section's slot entry injects. */
export interface LbsPoolFace {
  hooks: {
    /** Section snapshot bound by the renderer. */
    lbs: SnapshotStore<LbsPoolState>
  }
  /**
   * Re-read the namespace and credential descriptions.
   * @returns resolves when the refresh finishes.
   */
  load: () => Promise<void>
  /** Stage, save and discard secret drafts. */
  actions: SettingsFormActions
  /**
   * Remove one slot's stored key.
   * @param vendorId - owning vendor identifier.
   * @param slotRef - credential reference to unset.
   * @returns resolves once clear and refresh finish.
   */
  clear: (vendorId: LbsVendorId, slotRef: string) => Promise<void>
  /**
   * Apply a structural pool edit.
   * @param edit - structural edit payload.
   * @returns resolves once the edit and refresh settle.
   */
  edit: (edit: LbsPoolEdit) => Promise<void>
  /**
   * Commit one editor card's staged keys, optional new key and mode.
   * @param commit - staged card changes.
   * @returns ids of keys whose write failed.
   */
  applyCard: (commit: LbsCardCommit) => Promise<LbsCardResult>
  /**
   * Remove one key slot's credential and its pool entry.
   * @param vendorId - owning vendor identifier.
   * @param slotId - slot identifier to remove.
   * @returns resolves once removal and refresh finish.
   */
  removeSlot: (vendorId: LbsVendorId, slotId: string) => Promise<void>
}

/** Credential descriptions keyed by reference, held value-free. */
type Descriptions = Record<string, LbsCredentialInfo>

/** Compute a monotonic slot serial greater than any persisted numeric suffix. */
function nextSerialFor(document: LbsPoolDocument, currentSerial: number): number {
  let max = currentSerial
  for (const vendorId of LBS_VENDOR_IDS) {
    for (const slot of poolOf(document, vendorId).slots) {
      const match = /-(\d+)$/.exec(slot.id)
      if (match === null) continue
      const parsed = Number(match[1])
      if (Number.isInteger(parsed) && parsed > max) max = parsed
    }
  }
  return max + 1
}

/**
 * Bridge the settings namespace and the credentials Remote onto one
 * section snapshot. Structural edits write one path op per vendor; secret
 * drafts write through `credentials.set` on save.
 */
export class LbsPoolController {
  private readonly ctx: LbsPoolControllerContext
  private readonly form: LbsConfigForm
  private readonly store: SnapshotStore<LbsPoolState>
  private readonly face: LbsPoolFace
  private descriptions: Descriptions = {}
  private drafts: Record<string, string> = {}
  private failed = new Set<string>()
  private saving = false
  private available = false
  private structured = false
  private writable = false
  private slotSerial = 0
  private unsubscribe: () => void = () => {}
  private invalidate: Array<() => void> = []
  private disposed = false

  /** @param ctx - browser plugin context faces. */
  constructor(ctx: LbsPoolControllerContext) {
    this.ctx = ctx
    this.form = ctx.configForms.get(LBS_KEYRING_NS) as LbsConfigForm
    this.store = makeStore(() => this.projection())
    this.face = {
      hooks: { lbs: this.store },
      load: async () => { await this.load() },
      actions: {
        edit: (field, text) => { this.editDraft(field, text) },
        resetField: (field) => { this.resetDraft(field) },
        save: () => { void this.save() },
        discard: () => { this.discard() },
      },
      clear: async (vendorId, slotRef) => { await this.clear(vendorId, slotRef) },
      edit: async (change) => { await this.edit(change) },
      applyCard: async (commit) => { return await this.applyCard(commit) },
      removeSlot: async (vendorId, slotId) => { await this.removeSlot(vendorId, slotId) },
    }
    this.unsubscribe = this.form.subscribe(() => { this.publish() })
    if (ctx.$on !== undefined) {
      this.invalidate = [
        ctx.$on('settings/document-updated', () => { this.publish() }),
        ctx.$on('credentials/reference-updated', (ref) => { void this.refreshCredential(String(ref)) }),
      ]
    }
  }

  /**
   * Re-read the namespace view and describe every named reference.
   * @returns resolves when credential descriptions are refreshed.
   */
  async load(): Promise<void> {
    const snapshot = this.form.getSnapshot()
    this.structured = snapshot.status === 'ready'
    this.writable = this.structured && snapshot.writable
    const refs = this.structured ? refsOf(snapshot.value) : legacyRefs()
    const response = await this.ctx.remote.credentials.describe([...refs])
    if (this.disposed) return
    if (!response.ok) {
      this.available = false
      this.descriptions = {}
      this.publish()
      return
    }
    this.available = true
    this.descriptions = response.value
    this.publish()
  }

  /**
   * Re-describe one reference after the Host reports a change.
   * @param ref - credential reference to refresh.
   * @returns resolves when the description update is published.
   */
  async refreshCredential(ref: string): Promise<void> {
    const snapshot = this.form.getSnapshot()
    const structured = snapshot.status === 'ready'
    const refs = structured ? refsOf(snapshot.value) : legacyRefs()
    if (!refs.includes(ref)) return
    const response = await this.ctx.remote.credentials.describe([ref])
    if (this.disposed) return
    if (!response.ok) return
    const described = response.value[ref]
    if (described !== undefined) this.descriptions = { ...this.descriptions, [ref]: described }
    this.publish()
  }

  /**
   * Stage one secret draft for a slot.
   * @param field - draft field key (`<vendorId>:<slotId>`).
   * @param text - staged secret text.
   */
  editDraft(field: string, text: string): void {
    this.drafts = { ...this.drafts, [field]: text }
    this.publish()
  }

  /**
   * Drop one staged draft.
   * @param field - draft field key (`<vendorId>:<slotId>`).
   */
  resetDraft(field: string): void {
    const drafts = { ...this.drafts }
    Reflect.deleteProperty(drafts, field)
    this.drafts = drafts
    this.publish()
  }

  /**
   * Write every non-empty staged draft through the credentials Remote.
   * @returns resolves when all staged writes and refresh finish.
   */
  async save(): Promise<void> {
    if (this.saving) return
    const writes = Object.entries(this.drafts).filter(([, text]) => text.trim().length > 0)
    if (writes.length === 0) return
    this.saving = true
    this.publish()
    const nextFailed = new Set(this.failed)
    const remaining: Record<string, string> = {}
    for (const [field, text] of writes) {
      const ref = this.refForField(field)
      if (ref === undefined) continue
      try {
        await this.ctx.remote.credentials.set(ref, text.trim())
        if (this.disposed) return
        nextFailed.delete(field)
      } catch {
        if (this.disposed) return
        nextFailed.add(field)
        remaining[field] = text
      }
    }
    this.drafts = remaining
    this.failed = nextFailed
    this.saving = false
    await this.load()
  }

  /** Drop all drafts and failures. */
  discard(): void {
    this.drafts = {}
    this.failed = new Set<string>()
    this.publish()
  }

  /**
   * Remove one slot's stored key.
   * @param vendorId - owning vendor identifier.
   * @param slotRef - credential reference to unset.
   * @returns resolves when the credential clear and refresh finish.
   */
  async clear(vendorId: LbsVendorId, slotRef: string): Promise<void> {
    const field = this.fieldForRef(vendorId, slotRef)
    try {
      await this.ctx.remote.credentials.unset(slotRef)
      if (this.disposed) return
      if (field !== undefined) {
        this.failed.delete(field)
        Reflect.deleteProperty(this.drafts, field)
      }
      await this.refreshCredential(slotRef)
    } catch {
      if (this.disposed) return
      if (field !== undefined) this.failed.add(field)
      this.publish()
    }
  }

  /**
   * Apply one structural edit through a single settings path op.
   * @param change - structural edit to apply.
   * @returns resolves when the mutation and refresh finish.
   */
  async edit(change: LbsPoolEdit): Promise<void> {
    const snapshot = this.form.getSnapshot()
    const structured = snapshot.status === 'ready'
    const writable = structured && snapshot.writable
    if (!structured || !writable) return
    const current = normalizeDocument(snapshot.value)
    if (change.kind === 'add') this.slotSerial = nextSerialFor(current, this.slotSerial)
    const result = applyPoolEdit(current, change, { nextSlotSerial: this.slotSerial })
    const pool = poolOf(result.document, change.vendorId)
    const accepted = await this.form.mutate([vendorOp(change.vendorId, pool)], snapshot.revision)
    if (this.disposed) return
    if (!accepted) {
      this.failed.add(`${change.vendorId}:structure`)
      this.publish()
      return
    }
    this.failed.delete(`${change.vendorId}:structure`)
    if (result.added !== undefined) {
      this.descriptions = { ...this.descriptions, [result.added.ref]: { configured: false, writable: true } }
    }
    if (change.kind === 'remove') {
      const removed = poolOf(current, change.vendorId).slots.find(slot => slot.id === change.slotId)
      if (removed !== undefined && this.descriptions[removed.ref]?.configured === true) {
        try {
          await this.ctx.remote.credentials.unset(removed.ref)
        } catch (_unsetFailed) {
          /* next save or reload surfaces any lingering credential */
        }
        if (this.disposed) return
      }
    }
    await this.load()
  }

  /**
   * Commit one editor card as a unit: when the pool namespace is ready and
   * writable, persist any new slot and mode through one settings path op first,
   * rolling back an orphan new slot if storing its credential fails; when the
   * namespace is unavailable, allow key-only writes against legacy slots.
   * @param commit - vendor, staged keys, optional new key and mode.
   * @returns the ids whose credential write failed.
   */
  async applyCard(commit: LbsCardCommit): Promise<LbsCardResult> {
    const snapshot = this.form.getSnapshot()
    this.structured = snapshot.status === 'ready'
    this.writable = this.structured && snapshot.writable
    const newText = commit.newKey?.trim() ?? ''
    const refusalIds = Object.keys(commit.keys).length > 0
      ? Object.keys(commit.keys)
      : (newText.length > 0 ? ['new'] : [])
    if (!this.available || (this.structured && !this.writable)) {
      return { failed: refusalIds }
    }
    if (!this.structured) {
      const legacyPool = poolOf(normalizeDocument(null), commit.vendorId)
      const failed: string[] = []
      if (newText.length > 0 || (commit.mode !== undefined && commit.mode !== legacyPool.mode)) {
        if (newText.length > 0) failed.push('new')
      }
      for (const [slotId, text] of Object.entries(commit.keys)) {
        const value = text.trim()
        if (value.length === 0) continue
        const slot = legacyPool.slots.find(entry => entry.id === slotId)
        if (slot === undefined) continue
        try {
          await this.ctx.remote.credentials.set(slot.ref, value)
          if (this.disposed) return { failed }
          Reflect.deleteProperty(this.drafts, `${commit.vendorId}:${slotId}`)
        } catch {
          if (this.disposed) return { failed }
          failed.push(slotId)
        }
      }
      await this.load()
      return { failed }
    }

    const original = normalizeDocument(snapshot.value)
    let document = original
    let addedSlotId: string | undefined
    let addedRef: string | undefined
    if (newText.length > 0) {
      this.slotSerial = nextSerialFor(document, this.slotSerial)
      const added = applyPoolEdit(document, { kind: 'add', vendorId: commit.vendorId }, { nextSlotSerial: this.slotSerial })
      document = added.document
      addedSlotId = added.added?.id
      addedRef = added.added?.ref
    }
    if (commit.mode !== undefined && commit.mode !== poolOf(document, commit.vendorId).mode) {
      document = applyPoolEdit(document, { kind: 'mode', vendorId: commit.vendorId, mode: commit.mode }, { nextSlotSerial: this.slotSerial }).document
    }
    const pool = poolOf(document, commit.vendorId)
    const structurallyChanged = document !== original
    if (structurallyChanged) {
      const accepted = await this.form.mutate([vendorOp(commit.vendorId, pool)], snapshot.revision)
      if (this.disposed) return { failed: [] }
      if (!accepted) {
        this.failed.add(`${commit.vendorId}:structure`)
        this.publish()
        return { failed: refusalIds }
      }
      this.failed.delete(`${commit.vendorId}:structure`)
    }
    const writes: { id: string; ref: string; value: string }[] = []
    for (const [slotId, text] of Object.entries(commit.keys)) {
      const value = text.trim()
      if (value.length === 0) continue
      const slot = pool.slots.find(entry => entry.id === slotId)
      if (slot !== undefined) writes.push({ id: slotId, ref: slot.ref, value })
    }
    if (addedRef !== undefined) writes.push({ id: 'new', ref: addedRef, value: newText })
    const failed: string[] = []
    for (const write of writes) {
      try {
        await this.ctx.remote.credentials.set(write.ref, write.value)
        if (this.disposed) return { failed }
      } catch {
        if (this.disposed) return { failed }
        failed.push(write.id)
      }
    }
    if (addedSlotId !== undefined && failed.includes('new')) {
      const postMutate = this.form.getSnapshot()
      const currentDoc = normalizeDocument(postMutate.value)
      const rollback = applyPoolEdit(
        currentDoc,
        { kind: 'remove', vendorId: commit.vendorId, slotId: addedSlotId },
        { nextSlotSerial: this.slotSerial },
      )
      await this.form.mutate([vendorOp(commit.vendorId, poolOf(rollback.document, commit.vendorId))], postMutate.revision)
      if (this.disposed) return { failed }
    }
    for (const [slotId] of Object.entries(commit.keys)) {
      if (failed.includes(slotId)) continue
      Reflect.deleteProperty(this.drafts, `${commit.vendorId}:${slotId}`)
    }
    await this.load()
    return { failed }
  }

  /**
   * Remove one key slot as a unit: commit the pool removal via CAS first, then
   * clear its credential so a revision conflict never erases a live secret.
   * The last slot of a vendor is kept, matching the legacy single-key posture.
   * @param vendorId - vendor owning the slot.
   * @param slotId - slot identity.
   * @returns resolves once the slot and its credential are removed.
   */
  async removeSlot(vendorId: LbsVendorId, slotId: string): Promise<void> {
    const snapshot = this.form.getSnapshot()
    const structured = snapshot.status === 'ready'
    const writable = structured && snapshot.writable
    if (!structured || !writable) return
    const current = normalizeDocument(snapshot.value)
    const slot = poolOf(current, vendorId).slots.find(entry => entry.id === slotId)
    if (slot === undefined || poolOf(current, vendorId).slots.length <= 1) return
    const result = applyPoolEdit(current, { kind: 'remove', vendorId, slotId }, { nextSlotSerial: this.slotSerial })
    const accepted = await this.form.mutate([vendorOp(vendorId, poolOf(result.document, vendorId))], snapshot.revision)
    if (this.disposed) return
    if (!accepted) {
      this.failed.add(`${vendorId}:structure`)
      this.publish()
      throw new Error('settings/conflict')
    }
    this.failed.delete(`${vendorId}:structure`)
    Reflect.deleteProperty(this.drafts, `${vendorId}:${slotId}`)
    try {
      await this.ctx.remote.credentials.unset(slot.ref)
    } catch (error) {
      if (this.disposed) return
      await this.load()
      throw error
    }
    if (this.disposed) return
    await this.load()
  }

  /**
   * Expose the registration-side face injected into the settings section slot.
   * @returns the section face bound to this controller.
   */
  inject(): LbsPoolFace {
    return this.face
  }

  /** Release the form subscription and event listeners. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe()
    for (const off of this.invalidate) off()
    this.invalidate = []
  }

  /** Resolve the credential reference behind one staged draft field. */
  private refForField(field: string): string | undefined {
    const [vendorId, ...rest] = field.split(':')
    if (!isVendorId(vendorId)) return undefined
    const snapshot = this.form.getSnapshot()
    const doc = snapshot.status === 'ready' ? normalizeDocument(snapshot.value) : normalizeDocument(null)
    const pool = poolOf(doc, vendorId)
    return pool.slots.find(slot => `${vendorId}:${slot.id}` === `${vendorId}:${rest.join(':')}`)?.ref
  }

  /** Resolve the draft field for one slot reference. */
  private fieldForRef(vendorId: LbsVendorId, ref: string): string | undefined {
    const snapshot = this.form.getSnapshot()
    const doc = snapshot.status === 'ready' ? normalizeDocument(snapshot.value) : normalizeDocument(null)
    const pool = poolOf(doc, vendorId)
    const slot = pool.slots.find(entry => entry.ref === ref)
    return slot === undefined ? undefined : `${vendorId}:${slot.id}`
  }

  /** Publish the current projection into the snapshot store. */
  private publish(): void {
    if (this.disposed) return
    const snapshot = this.form.getSnapshot()
    this.structured = snapshot.status === 'ready'
    this.writable = this.structured && snapshot.writable
    this.store.set(this.projection())
  }

  /** @returns the current section state. */
  private projection(): LbsPoolState {
    return projectPoolState({
      raw: this.form.getSnapshot().value,
      credentials: this.descriptions,
      available: this.available,
      structured: this.structured,
      writable: this.writable,
      drafts: this.drafts,
      failed: this.failed,
      saving: this.saving,
      now: this.ctx.now?.() ?? Date.now(),
    })
  }
}

/** Narrow a string to the vendor id union. */
function isVendorId(value: string | undefined): value is LbsVendorId {
  return value !== undefined && (LBS_VENDOR_IDS as readonly string[]).includes(value)
}

/** Minimal in-memory snapshot store compatible with the renderer's hook face. */
function makeStore<S>(project: () => S): SnapshotStore<S> {
  let current = project()
  const listeners = new Set<() => void>()
  return {
    getSnapshot() { return current },
    set(value: S) {
      current = value
      for (const listener of listeners) listener()
    },
    update() { /* the controller replaces state wholesale */ },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
