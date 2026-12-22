/** Browser plugin: one retained Sidebar map per Session, opened from that Session's conversation. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { BrowserStorage } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { createElement, useSyncExternalStore, type ReactNode } from 'react'
import { createMapSessionBinding, useMapTabOwnership, type MapSessionBinding } from './default-open.ts'
import { MapTabBody, type MapTabBodyProps } from './MapTabBody.tsx'
import { MapSessionAction, type MapSessionActionProps } from './MapSessionAction.tsx'
import { MAP_TAB_ID, mapTabDefinition } from './definition.ts'
import { createGestureSubmit, type PanelSubmit } from './gesture-submit.ts'
import { createPanelChangeSubmit, type PanelChangeSubmit } from './change-submit.ts'
import type { MapImageUrl } from './face.ts'
import { createLayerDataCache, type LayerDataCache } from './layer-data-cache.ts'
import { en, NS, zh } from './locales.ts'
import { MapToolCard } from './MapToolCard.tsx'
import { MapExportCards } from './MapExportCards.tsx'
import { turnExportsDefinition } from './turn-exports.ts'
import { installMapTheme } from './map-theme.ts'
import { ALL_TOOL_CARD_DICTIONARY } from '../tool-cards/index.ts'
import { mapSourceResourceProvider } from './source-client.ts'
import { createWaybackCatalogOwner, type WaybackCatalogOwner } from './wayback-catalog.ts'

const WAYBACK_CATALOG_TTL_MS = 300_000
const WAYBACK_CATALOG_TIMEOUT_MS = 15_000
const WAYBACK_CATALOG_MAX_BODY_BYTES = 1 << 20

interface BoundMapTabSlotProps extends MapTabBodyProps {
  readonly mounted: ClientContext['sidebarRight']['mounted']
  readonly binding: MapSessionBinding
  readonly panelSubmit: PanelSubmit
  readonly changeSubmit: PanelChangeSubmit
  readonly imageUrl: MapImageUrl
  readonly browserStorage: BrowserStorage
  readonly waybackCatalog: WaybackCatalogOwner
  readonly layerDataCache: LayerDataCache
}

function BoundMapTab({
  mounted, binding, panelSubmit, changeSubmit, imageUrl, browserStorage, waybackCatalog, layerDataCache, ...props
}: BoundMapTabSlotProps): ReactNode {
  const { tab } = props.useTabInfo()
  const owns = useMapTabOwnership(binding, props.sessionId, tab.id)
  // Restored duplicates may reach React before their layout can be reconciled.
  // Only the canonical record is allowed to start the asynchronous SDK load.
  const blank = props.useSession(snapshot => snapshot.blank)
  const current = useSyncExternalStore(listener => mounted.subscribe(listener), () => mounted.getSnapshot() === props.sessionId)
  if (!owns || (blank && !current)) return null
  return createElement(MapTabBody, {
    ...props,
    key: props.sessionId,
    panelSubmit,
    changeSubmit,
    imageUrl,
    browserStorage,
    waybackCatalog,
    layerDataCache,
  })
}

interface MapSessionActionSlotProps extends Omit<MapSessionActionProps, 'binding'> {
  readonly binding: MapSessionBinding
}

function MapSessionActionEntry({ binding, ...props }: MapSessionActionSlotProps): ReactNode {
  return createElement(MapSessionAction, { ...props, binding })
}

/** Required browser services for session-bound map navigation and the session queue. */
export const inject = ['slots', 'sidebarRightTabs', 'sidebarRight', 'locale', 'sessions', 'resources', 'uiConversation', 'browserStorage']

/**
 * Register the unique map page and a conversation action targeting the same Session.
 * @param ctx - client services owned by the map plugin's lifetime.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => installMapTheme(), 'map-container: theme')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'map-container: dictionaries')
  // One keyed conversation row per dictionary tool; unlisted tools keep the generic row.
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of Object.keys(ALL_TOOL_CARD_DICTIONARY)) {
      yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: NS }, MapToolCard)
    }
  }), 'map-container: tool rows')
  ctx.effect(() => ctx.uiConversation.events.register(turnExportsDefinition), 'map-container: turn export data')
  ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'map-exports', locale: NS,
  }, MapExportCards)), 'map-container: turn export cards')
  const t = ctx.locale.bind(NS)
  // The panel write channel: same queue seam, its own retain reference source.
  const panelSubmit = createGestureSubmit(ctx, 'mapPanel')
  const changeSubmit = createPanelChangeSubmit()
  const binding = createMapSessionBinding(ctx.sidebarRight)
  ctx.effect(() => () => binding.dispose(), 'map-container: session binding')
  ctx.effect(() => ctx.resources.register(mapSourceResourceProvider()), 'map-container: source catalog resource')
  // React-free and plugin-owned: one shared catalog request, cache, and listener set for every open map.
  const waybackCatalog = createWaybackCatalogOwner({
    storage: ctx.browserStorage as BrowserStorage, ttlMs: WAYBACK_CATALOG_TTL_MS, timeoutMs: WAYBACK_CATALOG_TIMEOUT_MS, maxBodyBytes: WAYBACK_CATALOG_MAX_BODY_BYTES,
  })
  ctx.effect(() => () => waybackCatalog.dispose(), 'map-container: wayback catalog owner')
  const layerDataCache = createLayerDataCache()
  ctx.effect(() => () => layerDataCache.clear(), 'map-container: layer data cache')
  const imageUrl: MapImageUrl = (sessionId, attachment) => ctx.uiConversation.imageUrl(sessionId, attachment)
  const renderTab = (props: MapTabBodyProps): ReactNode => createElement(BoundMapTab, {
    ...props,
    mounted: ctx.sidebarRight.mounted,
    binding,
    panelSubmit,
    changeSubmit,
    imageUrl,
    browserStorage: ctx.browserStorage as BrowserStorage,
    waybackCatalog,
    layerDataCache,
  })
  const renderAction = (props: Omit<MapSessionActionProps, 'binding'>): ReactNode =>
    createElement(MapSessionActionEntry, { ...props, binding })

  ctx.effect(() => ctx.sidebarRightTabs.register({
    ...mapTabDefinition(() => t('view.map')),
    guide: [{ id: 'open-map', order: 30, title: () => t('view.map'), description: () => t('view.description') }],
  }), 'map-container: type')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: MAP_TAB_ID, locale: NS }, renderTab,
  )), 'map-container: body')
  ctx.effect(() => ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options', id: 'session-map', order: -10, locale: NS,
  }, renderAction)), 'map-container: new session action')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'session-map', order: -10, locale: NS,
  }, renderAction)), 'map-container: conversation action')
}
