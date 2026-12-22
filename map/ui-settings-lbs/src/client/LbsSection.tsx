/**
 * LBS key pool settings section, aligned with the Models settings page:
 * provider-style row cards with credential dots, one editor card at a time,
 * an add card behind one button, a destructive-removal confirmation dialog,
 * and an aria-live saved notice. Pool-specific controls (usage mode, enable,
 * order) live inside the same editor card. Styles compile from a real
 * `LbsSection.module.css` through the map layer's CSS Modules pipeline, the
 * same mechanism the Models settings page uses.
 */

import { useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, IconPlusOutlineRegular, Modal, SegmentedControl, Switch, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LbsKeyMode, LbsVendorId } from '@map-harness/lbs-keyring/contract'
import type { LbsPoolFace } from './pool-controller.ts'
import type { LbsPoolRow, LbsPoolState, LbsPoolVendor } from './pool-model.ts'
import {
  modeHintKey, modeLabelKey, vendorHintKey, vendorLabelKey,
  type LbsSettingsLocaleKey,
} from './locales.ts'
import styles from './LbsSection.module.css'

/** Props the renderer binds for the LBS section. */
export type LbsSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.lbs'>
  & InjectFace<LbsPoolFace>

/** Translate function type for this namespace. */
type Translate = (key: LbsSettingsLocaleKey) => string

/** Action subset passed from `LbsSection` into child cards and dialogs. */
type LbsSectionActions = Pick<LbsPoolFace, 'clear' | 'edit' | 'applyCard' | 'removeSlot'>

const EYE_CONTOUR = 'M1.5 8C2.9 5.25 5.25 3.5 8 3.5C10.75 3.5 13.1 5.25 14.5 8C13.1 10.75 10.75 12.5 8 12.5C5.25 12.5 2.9 10.75 1.5 8Z'
const EYE_PATH = `${EYE_CONTOUR}M10 8C10 9.1 9.1 10 8 10C6.9 10 6 9.1 6 8C6 6.9 6.9 6 8 6C9.1 6 10 6.9 10 8Z`
const EYE_OFF_PATH = `${EYE_CONTOUR}M2.5 2.5L13.5 13.5`

/** Write-only credential input with a reveal toggle, as on the Models page. */
function ApiKeyInput(props: {
  id: string
  value: string
  configured: boolean
  disabled: boolean
  t: Translate
  onChange: (value: string) => void
}): ReactNode {
  const [revealed, setRevealed] = useState<string | undefined>()
  const shown = props.value.length > 0 && revealed === props.value
  return (
    <div className={styles['keyInput']}>
      <input
        id={props.id}
        className={styles['input']}
        type={shown ? 'text' : 'password'}
        autoComplete="new-password"
        value={props.value}
        placeholder={props.configured ? props.t('keyPlaceholderSaved') : props.t('keyPlaceholder')}
        disabled={props.disabled}
        onChange={(event) => { setRevealed(undefined); props.onChange(event.target.value) }}
      />
      {props.value.length === 0 ? null : (
        <button
          type="button"
          className={styles['keyToggle']}
          aria-label={props.t(shown ? 'keyHide' : 'keyReveal')}
          aria-pressed={shown}
          disabled={props.disabled}
          onClick={() => { setRevealed(shown ? undefined : props.value) }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" aria-hidden="true">
            <path d={shown ? EYE_OFF_PATH : EYE_PATH} />
          </svg>
        </button>
      )}
    </div>
  )
}

/** Credential dots and status badges for one key field. */
function KeyBadges(props: { row: LbsPoolRow; t: Translate }): ReactNode {
  const { row, t } = props
  return (
    <div className={styles['badges']} data-lbs-status={row.slot.id}>
      <span
        className={`${styles['credentialDot']} ${row.configured ? styles['credentialDotConfigured'] : styles['credentialDotMissing']}`}
        role="img"
        aria-label={row.configured ? t('credentialConfigured') : t('credentialMissing')}
        title={row.configured ? t('configured') : t('notConfigured')}
      />
      <span data-lbs-active={row.active ? 'true' : 'false'}>
        <Tag tone={row.active ? 'success' : 'quiet'}>{row.active ? t('active') : t('standby')}</Tag>
      </span>
      {!row.enabled ? <Tag tone="quiet">{t('disabled')}</Tag> : null}
      {row.cooling ? <Tag tone="warning">{t('cooling')}</Tag> : <Tag tone="success">{t('healthy')}</Tag>}
      {!row.writable ? <Tag tone="danger">{t('readOnlyKey')}</Tag> : null}
      <span>{`${t('useCount')} ${String(row.useCount)}`}</span>
      {row.failed ? <p className={styles['error']} role="status">{t('rowFailed')}</p> : null}
    </div>
  )
}

/** One key's editor field, with the pool-specific controls inline. */
function KeyField(props: {
  vendor: LbsPoolVendor
  row: LbsPoolRow
  index: number
  total: number
  draft: string
  t: Translate
  poolDisabled: boolean
  keysDisabled: boolean
  onDraft: (value: string) => void
  onRemove: (vendorId: LbsVendorId, slotId: string, ref: string) => void
  actions: LbsSectionActions
}): ReactNode {
  const { vendor, row, index, total, draft, t, poolDisabled, keysDisabled, onDraft, actions } = props
  const inputId = `lbs-key-${vendor.id}-${row.slot.id}`
  const keyDisabled = keysDisabled || !row.writable
  return (
    <div className={styles['field']} data-lbs-row={row.slot.id} data-lbs-ref={row.slot.ref}>
      <label className={styles['fieldLabel']} htmlFor={inputId}>
        {`${t('keyLabel')} ${String(index + 1)} · ${row.slot.ref}`}
      </label>
      <ApiKeyInput
        id={inputId}
        value={draft}
        configured={row.configured}
        disabled={keyDisabled}
        t={t}
        onChange={onDraft}
      />
      <p className={styles['hint']}>{t(vendorHintKey(vendor.id))}</p>
      <KeyBadges row={row} t={t} />
      <div className={styles['rowControls']}>
        <div className={styles['enableRow']}>
          <span>{t('enableLabel')}</span>
          <Switch
            checked={row.enabled}
            label={t('enableLabel')}
            disabled={poolDisabled}
            onChange={(enabled) => { void actions.edit({ kind: 'enable', vendorId: vendor.id, slotId: row.slot.id, enabled }) }}
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={poolDisabled || index === 0}
          onClick={() => { void actions.edit({ kind: 'move', vendorId: vendor.id, slotId: row.slot.id, delta: -1 }) }}
        >
          {t('moveUp')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={poolDisabled || index === total - 1}
          onClick={() => { void actions.edit({ kind: 'move', vendorId: vendor.id, slotId: row.slot.id, delta: 1 }) }}
        >
          {t('moveDown')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={keyDisabled || !row.configured}
          onClick={() => { void actions.clear(vendor.id, row.slot.ref) }}
        >
          {t('clear')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className={styles['dangerButton']}
          disabled={poolDisabled || !vendor.canRemove}
          onClick={() => { props.onRemove(vendor.id, row.slot.id, row.slot.ref) }}
        >
          {t('remove')}
        </Button>
      </div>
    </div>
  )
}

/** Props shared by the vendor editor card and the add card. */
interface EditorProps {
  vendor: LbsPoolVendor
  state: LbsPoolState
  actions: LbsSectionActions
  t: Translate
  poolDisabled: boolean
  keysDisabled: boolean
  onClose: () => void
  onSaved: (vendorId: LbsVendorId) => void
  onRemove: (vendorId: LbsVendorId, slotId: string, ref: string) => void
  /** Setup posture renders an emphasized card title. */
  setup?: boolean
}

/** One vendor's editor card: keys, mode, add-button and Apply/Cancel. */
function VendorCard(props: EditorProps): ReactNode {
  const { vendor, state, actions, t, poolDisabled, keysDisabled, onClose, onSaved, onRemove, setup } = props
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [newKey, setNewKey] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [mode, setMode] = useState<LbsKeyMode>(vendor.mode)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>()
  const idPrefix = useId()
  useEffect(() => {
    setMode(vendor.mode)
  }, [vendor.mode])
  const canWriteAnyKey = !keysDisabled && vendor.rows.some(row => row.writable)
  const applyDisabled = busy || (poolDisabled && !canWriteAnyKey)
  const apply = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    const result = await actions.applyCard({
      vendorId: vendor.id,
      keys: drafts,
      ...newKey.trim().length > 0 ? { newKey } : {},
      ...mode !== vendor.mode ? { mode } : {},
    })
    setBusy(false)
    if (result.failed.length > 0) {
      setFailure(t('saveFailed'))
      return
    }
    setDrafts({})
    setNewKey('')
    setAddOpen(false)
    onSaved(vendor.id)
    onClose()
  }
  return (
    <div className={`${styles['rowCard']} ${setup === true ? styles['setupCard'] : ''}`} data-lbs-editor={vendor.id}>
      <div className={styles['rowHead']}>
        <span className={styles['rowIdentity']}>
          <span className={styles['rowName']}>{t(vendorLabelKey(vendor.id))}</span>
          <span className={styles['rowTag']}>{t(modeLabelKey(mode))}</span>
        </span>
      </div>
      <div className={styles['editor']}>
        {setup === true && (
          <div className={styles['editorHeader']}>
            <h3 className={styles['editorTitle']}>{t('setupTitle')}</h3>
            <p className={styles['hint']}>{t('setupHint')}</p>
          </div>
        )}
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('mode.label')}</span>
          <SegmentedControl<LbsKeyMode>
            id={`${idPrefix}-mode-${vendor.id}`}
            label={t('mode.label')}
            value={mode}
            options={state.modes.map(value => ({ value, label: t(modeLabelKey(value)) }))}
            onChange={setMode}
            disabled={poolDisabled || busy}
          />
          <p className={styles['hint']} data-lbs-mode-hint={vendor.id}>{t(modeHintKey(mode))}</p>
        </div>
        {vendor.rows.map((row, index) => (
          <KeyField
            key={row.slot.id}
            vendor={vendor}
            row={row}
            index={index}
            total={vendor.rows.length}
            draft={drafts[row.slot.id] ?? ''}
            t={t}
            poolDisabled={poolDisabled || busy}
            keysDisabled={keysDisabled || busy}
            onDraft={(value) => { setDrafts(previous => ({ ...previous, [row.slot.id]: value })) }}
            actions={actions}
            onRemove={onRemove}
          />
        ))}
        <div className={styles['addBlock']}>
          {addOpen ? (
            <div className={styles['addCard']}>
              <label className={styles['fieldLabel']} htmlFor={`${idPrefix}-new-${vendor.id}`}>{t('apiKeyLabel')}</label>
              <ApiKeyInput
                id={`${idPrefix}-new-${vendor.id}`}
                value={newKey}
                configured={false}
                disabled={poolDisabled || keysDisabled || busy}
                t={t}
                onChange={setNewKey}
              />
              <p className={styles['hint']}>{t('addHint')}</p>
              <Button variant="outline" size="sm" onClick={() => { setNewKey(''); setAddOpen(false) }}>
                {t('cancel')}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              className={styles['addButton']}
              disabled={poolDisabled || !vendor.canAdd || busy}
              title={vendor.canAdd ? undefined : t('maxKeys')}
              onClick={() => { setAddOpen(true) }}
            >
              <IconPlusOutlineRegular />
              {t('add')}
            </button>
          )}
        </div>
        {failure === undefined ? null : <p className={styles['error']} role="status">{failure}</p>}
        <div className={styles['editorActions']}>
          <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" size="sm" disabled={applyDisabled} onClick={() => { void apply() }}>
            {busy ? t('applying') : t('apply')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Destructive-removal confirmation, as on the Models page. */
function RemoveDialog(props: {
  target: { vendorId: LbsVendorId; slotId: string; ref: string; configured: boolean }
  t: Translate
  removeSlot: LbsPoolFace['removeSlot']
  busy: boolean
  setBusy: (busy: boolean) => void
  onClose: () => void
  onRemoved: (vendorId: LbsVendorId) => void
}): ReactNode {
  const { target, t, removeSlot, busy, setBusy, onClose, onRemoved } = props
  const [failure, setFailure] = useState<string | undefined>()
  const confirm = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      await removeSlot(target.vendorId, target.slotId)
      onRemoved(target.vendorId)
      onClose()
    } catch {
      setFailure(t('deleteFailure'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('cancel')}
      title={t('deleteTitle')}
      footer={(
        <div className={styles['modalFooter']}>
          <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="outline" size="sm" className={styles['dangerButton']} disabled={busy} onClick={() => { void confirm() }}>
            {busy ? t('deleting') : t('deleteConfirm')}
          </Button>
        </div>
      )}
    >
      <p className={styles['intro']}>
        {target.configured ? t('deleteDescriptionWithCredential') : t('deleteDescription')}
      </p>
      <p className={styles['hint']}>{target.ref}</p>
      {failure === undefined ? null : <p className={styles['error']} role="status">{failure}</p>}
    </Modal>
  )
}

/**
 * Render the LBS key pool section in the Models page's card language.
 * @param props - locale copy, the section snapshot, and the controller face.
 * @returns the section body.
 */
export function LbsSection(props: LbsSectionProps): ReactNode {
  const { t } = props
  const state = props.useLbs(snapshot => snapshot)
  useEffect(() => { void props.load() }, [props.load])
  const [editing, setEditing] = useState<LbsVendorId | undefined>()
  const [savedVendor, setSavedVendor] = useState<LbsVendorId | undefined>()
  const [removeTarget, setRemoveTarget] = useState<{ vendorId: LbsVendorId; slotId: string; ref: string; configured: boolean } | undefined>()
  const [removing, setRemoving] = useState(false)
  const actions: LbsSectionActions = {
    clear: props.clear,
    edit: props.edit,
    applyCard: props.applyCard,
    removeSlot: props.removeSlot,
  }
  const poolReadOnly = !state.shell.writable
  const keysDisabled = !state.shell.available
  const anyRowWritable = state.vendors.some(vendor => vendor.rows.some(row => row.writable))
  const anyConfigured = state.vendors.some(vendor => vendor.configuredCount > 0)
  const firstUnconfigured = state.vendors.find(vendor => vendor.configuredCount === 0)
  const setupVendor = !anyConfigured && editing === undefined ? firstUnconfigured : undefined
  const openCard = (vendorId: LbsVendorId): void => {
    setSavedVendor(undefined)
    setEditing(vendorId)
  }
  const handleRemove = (vendor: LbsPoolVendor) => (vendorId: LbsVendorId, slotId: string, ref: string): void => {
    const row = vendor.rows.find(entry => entry.slot.id === slotId)
    setRemoveTarget({ vendorId, slotId, ref, configured: row?.configured ?? false })
  }
  return (
    <div className={styles['section']}>
      <h2 className={styles['title']}>{t('title')}</h2>
      <p className={styles['intro']}>{t('intro')}</p>
      {!state.shell.available ? <p className={styles['error']} role="status">{t('loadFailed')}</p> : null}
      {state.shell.available && poolReadOnly ? (
        <p className={styles['notice']} role="status">{anyRowWritable ? t('poolReadOnly') : t('readOnlyNotice')}</p>
      ) : null}
      {savedVendor === undefined ? null : (
        <p className={styles['savedNotice']} role="status" aria-live="polite" data-lbs-saved={savedVendor}>
          {t('savedVendor')}
        </p>
      )}
      <ul className={styles['rows']}>
        {state.vendors.map(vendor => {
          if (vendor.id === setupVendor?.id || editing === vendor.id) {
            const isSetup = vendor.id === setupVendor?.id
            return (
              <li key={vendor.id} data-lbs-vendor={vendor.id}>
                <VendorCard
                  key={vendor.id}
                  vendor={vendor}
                  state={state}
                  actions={actions}
                  t={t}
                  poolDisabled={poolReadOnly || state.shell.saving}
                  keysDisabled={keysDisabled || state.shell.saving}
                  setup={isSetup}
                  onClose={() => { setEditing(undefined) }}
                  onSaved={(vendorId) => { setSavedVendor(vendorId) }}
                  onRemove={handleRemove(vendor)}
                />
              </li>
            )
          }
          return (
            <li key={vendor.id} className={styles['rowCard']} data-lbs-vendor={vendor.id}>
              <div className={styles['rowHead']}>
                <span className={styles['rowIdentity']}>
                  <span className={styles['rowName']}>{t(vendorLabelKey(vendor.id))}</span>
                  <span className={styles['rowTag']}>{t(modeLabelKey(vendor.mode))}</span>
                  <span className={styles['dots']} data-lbs-dots={vendor.id}>
                    {vendor.rows.map(row => (
                      <span
                        key={row.slot.id}
                        className={`${styles['credentialDot']} ${row.configured ? styles['credentialDotConfigured'] : styles['credentialDotMissing']}`}
                        role="img"
                        aria-label={row.configured ? t('credentialConfigured') : t('credentialMissing')}
                        title={row.configured ? t('configured') : t('notConfigured')}
                        data-lbs-dot={row.slot.id}
                      />
                    ))}
                  </span>
                  <span data-lbs-summary={vendor.id}>
                    <Tag tone="info">{`${t('configuredSummary')} ${String(vendor.configuredCount)}/${String(vendor.rows.length)}`}</Tag>
                  </span>
                </span>
                <span className={styles['rowActions']} data-lbs-row-actions={vendor.id}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={state.shell.saving}
                    onClick={() => { openCard(vendor.id) }}
                  >
                    {t('edit')}
                  </Button>
                  <button
                    type="button"
                    className={`${styles['addButton']} ${styles['compactAddButton']}`}
                    disabled={poolReadOnly || state.shell.saving || !vendor.canAdd}
                    onClick={() => { openCard(vendor.id) }}
                  >
                    <IconPlusOutlineRegular />
                    {t('add')}
                  </button>
                </span>
              </div>
            </li>
          )
        })}
      </ul>
      {removeTarget === undefined ? null : (
        <RemoveDialog
          key={`${removeTarget.vendorId}:${removeTarget.slotId}`}
          target={removeTarget}
          t={t}
          removeSlot={props.removeSlot}
          busy={removing}
          setBusy={setRemoving}
          onClose={() => { setRemoveTarget(undefined) }}
          onRemoved={(vendorId) => { setSavedVendor(vendorId) }}
        />
      )}
    </div>
  )
}
