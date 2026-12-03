/**
 * The P0b data-chain tools: `catalog_register` (immutable resource versions
 * copied into the controlled store), `catalog_resolve` (exact-ref resolution
 * into a frozen RetrievalBundle), and `map_save` (the cross-storage save that
 * confirms artifact and catalog durability before the session checkpoint).
 *
 * Publish tools pair with their accepted `tool/call` through the
 * `spatialCatalog` projection — the trusted `sourceCallSeq` every publish
 * operation cites — so a retry can only ever return an already-published
 * object, never recompute from a changed source. Every failure carries a
 * stable `SpatialErrorCode`/`CATALOG_*` prefix in its model-visible text.
 */
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  type CatalogResultResource,
  buildCatalogResultMeta,
} from './catalog-meta.ts'
import { buildMapSaveReceiptMeta, type MapSaveStageStatus } from './save-meta.ts'
import { SpatialError } from './spatial-errors.ts'
import {
  CatalogError,
  COPY_LIMIT_NOTE,
  parseCatalogRef,
  type PendingPublishCall,
  RECALL_NOTE,
  type SessionSpatialCatalog,
  type SpatialCatalogService,
} from '@map-harness/spatial-catalog'
import {
  type GeoJsonFeatureCollection,
  type MapContainerService,
  type MapProjectionState,
} from '@map-harness/map-container'
import type { Session } from '@deepseek-ai/dsh-session'
import { assertCrsSupported, loadGeoJsonString, readBoundedWorkspaceFile, type GeoSource } from './geo-source.ts'
import { isWgs84FamilyCrs, MAX_REGISTER_BYTES } from '@map-harness/spatial-catalog'
import { renderJson } from './output.ts'
import { serviceOf } from './service-context.ts'
import { decodeJsonParam } from './json-param.ts'
import {
  poiFeatureIdentity,
  SPATIAL_SEARCH_SERVICE,
  type SpatialSearchService,
  type SpatialSearchResult,
} from '@map-harness/spatial-connect'

/** The tool session a catalog tool requires (inferred; no extra package dep). */
export type ToolSession = NonNullable<ToolRunContext['agent']>['session']

/**
 * Resolve the calling agent's session; every catalog tool requires an agent caller.
 * @param exec - tool run context carrying the calling agent.
 * @returns the active agent session.
 * @throws {SpatialError} when no agent session caller is present.
 */
export function sessionOf(exec: ToolRunContext): ToolSession {
  const session = exec.agent?.session
  if (session === undefined || typeof session.id !== 'string') {
    throw new SpatialError('INVALID_ARGUMENT', 'catalog tools require an agent session caller')
  }
  return session
}

/**
 * Validate a `retry_of` call-sequence argument as a non-negative integer.
 * @param retryOf - raw `retry_of` parameter value.
 * @returns the validated integer call sequence.
 * @throws {SpatialError} with `INVALID_ARGUMENT` when `retryOf` is not a non-negative integer.
 */
export function assertValidRetryOf(retryOf: unknown): number {
  if (typeof retryOf !== 'number' || !Number.isInteger(retryOf) || retryOf < 0) {
    throw new SpatialError('INVALID_ARGUMENT', 'retry_of must be a non-negative integer call seq')
  }
  return retryOf
}

/**
 * Reach the calling conversation's own catalog library from the tool's
 * execution context: the host-plane service is a process-level router, so
 * this binds the agent caller's session id to its per-session store view.
 * Every subsequent call on the returned view reads and writes only that
 * conversation's database.
 * @param exec - tool run context carrying the calling agent.
 * @returns the caller's session-scoped spatial catalog handle.
 */
export function catalogServiceOf(exec: ToolRunContext): SessionSpatialCatalog {
  const catalog = serviceOf<SpatialCatalogService>(exec, 'spatialCatalog')
  if (catalog === undefined) {
    throw new SpatialError('SPATIAL_SERVICE_UNAVAILABLE', 'spatial catalog service is unavailable in this process')
  }
  return catalog.forSession(sessionOf(exec).id)
}

/** Reach the map read face (host-plane service). */
function mapServiceOf(exec: ToolRunContext): MapContainerService {
  const map = serviceOf<MapContainerService>(exec, 'map')
  if (map === undefined) throw new SpatialError('SPATIAL_SERVICE_UNAVAILABLE', 'map container service is unavailable in this process')
  return map
}

/**
 * The tools whose successful results publish catalog objects and therefore
 * pair with their accepted `tool/call`: the two P0b originals, the two P1
 * data-resourcing tools, the six P2
 * stat/pattern tools, the eight P3 decision-model tools, the visualization
 * style publisher, the terrain line-of-sight tool, the stream
 * materialization tool, and the scale scan publisher.
 */
export type PublishToolName = 'catalog_register' | 'catalog_merge' | 'data_import' | 'data_export' | 'geo_buffer' | 'geo_union' | 'geo_difference' | 'stats_zonal' | 'stats_autocorrelation' | 'stats_hotspot' | 'pattern_change' | 'pattern_cluster' | 'pattern_flow' | 'attribution_association' | 'attribution_explain' | 'attribution_effect' | 'forecast_validate' | 'forecast_fit' | 'forecast_predict' | 'scenario_compare' | 'location_allocate' | 'viz_create_style' | 'viz_density' | 'viz_export_kml' | 'viz_aggregate' | 'geo_line_of_sight' | 'terrain_viewshed' | 'stream_materialize' | 'scale_scan'

/**
 * Resolve the accepted publish `tool/call` this execution pairs with, through
 * the catalog projection's pending entries. Publish tools without that
 * pairing cannot cite an honest `sourceCallSeq`, so they fail loud instead of
 * publishing.
 * @param exec - tool run context carrying call id and abort signal.
 * @param service - caller's session-scoped spatial catalog service.
 * @param session - active agent session.
 * @param name - expected publishing tool name.
 * @returns the accepted pending publish call record.
 */
export function requirePendingPublish(
  exec: ToolRunContext,
  service: SessionSpatialCatalog,
  session: Session,
  name: PublishToolName,
): PendingPublishCall {
  exec.signal.throwIfAborted()
  const pending = service.pendingPublishCallOf(session, exec.callId)
  if (pending === undefined) {
    throw new SpatialError('SPATIAL_SERVICE_UNAVAILABLE', `publish requires its accepted tool/call in the session log before execution (${name})`)
  }
  if (pending.name !== name) {
    throw new SpatialError('INVALID_ARGUMENT', `session call ${exec.callId} is paired with tool ${pending.name}, not ${name}`)
  }
  return pending
}

/** Render helper shared by the catalog tools: model text omits the durable meta. */
function renderCatalogJson(value: JsonValue): ReturnType<typeof renderJson> {
  const { meta: _meta, ...rest } = value as Record<string, unknown>
  return renderJson(rest)
}

/** Shared model guidance for the optional online source request. */
export const ONLINE_SOURCE_DESCRIPTION = 'Fetch and register Tianditu data: {kind:"geocode",query} for one address candidate; {kind:"reverse",point:[lon,lat]}; {kind:"search",query,bbox:[west,south,east,north] OR region:"administrative code",limit?:1..20,offset?:0..10000,level?:1..18,stitch?:boolean,allow_partial?:boolean}; {kind:"district",query,boundary?:boolean}. Search requires exactly one bbox or region; no default city. A center+radius query has no native form: derive the bbox with r in degrees — west/east = lon∓r/(111.32*cos(latRad)), south/north = lat∓r/111.32 (r_km/111.32 for degree conversion). When offset is omitted (default stitch: true), search automatically paginates exhaustively and adaptively subdivides dense bboxes (2x2 quadtree), deduplicating across pages/tiles into ONE complete immutable resource with no artificial count or page cap; pass explicit offset or stitch:false only when you specifically need a single page. Exhausted tile/page failures reject registration by default so incomplete data never corrupts spatial analysis; pass allow_partial:true to keep collected POIs with failed_tiles and later combine recovered tiles or separate queries with catalog_merge. Coordinates use CGCS2000 geographic (EPSG:4490). Search defaults to limit 20 when stitched (10 single-page) and level 12; district boundary defaults false. Requires a configured provider; mutually exclusive with path/crs.'

/** `catalog_register`: copy, validate, and publish one immutable resource version. */
export const catalogRegister = defineTool({
  name: 'catalog_register',
  description:
    'Register a workspace GeoJSON file or an online spatial query as an immutable catalog resource. '
    + 'Returns a versioned ref and feature refs for analysis and map_add_layer; online results include a bounded '
    + 'candidate preview, source and pagination. Stored bytes never change with the source. Retry returns the '
    + 'original publication without rereading a file or repeating a network request.',
  parameters: {
    path: { type: 'string', description: 'GeoJSON file path (workspace-relative or absolute); mutually exclusive with online.' },
    online: { type: 'json', description: ONLINE_SOURCE_DESCRIPTION },
    crs: { type: 'string', description: 'Source CRS of the file; defaults to WGS84.' },
    name: { type: 'string', description: 'Stable resource name; re-registering one name publishes the next version of that resource.' },
    authorization: { type: 'string', description: 'Authorization domain to publish under; defaults to the local domain.' },
    retry_of: { type: 'number', description: 'Seq of this session\'s original catalog_register `tool/call` to retry: returns the already-published version and never re-reads the path.' },
  },
  output: {
    schema: { type: 'json' },
    render: (_args, value) => renderCatalogJson(value),
    presentationMeta: (_args, value) => (value as { meta?: JsonValue }).meta ?? null,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted()
    const { path, online, crs, name, authorization, retry_of: retryOf } = args as {
      path?: string
      online?: JsonValue
      crs?: string
      name?: string
      authorization?: string
      retry_of?: number
    }
    if ((path === undefined) === (online === undefined) && !(retryOf !== undefined && path === undefined && online === undefined)) {
      throw new SpatialError('INVALID_ARGUMENT', 'catalog_register requires exactly one of path or online (neither is needed for retry_of)')
    }
    if (online !== undefined && crs !== undefined) throw new SpatialError('INVALID_ARGUMENT', 'online sources declare their own CRS; omit crs')
    const session = sessionOf(exec)
    const catalog = catalogServiceOf(exec)
    // The authorization domain is a deployment decision owned by the host:
    // a model-supplied domain that differs from the deployment domain refuses
    // loudly instead of being silently rewritten.
    const publishDomain = catalog.deploymentDomain()
    if (authorization !== undefined && authorization !== publishDomain) {
      throw new SpatialError(
        'INVALID_ARGUMENT',
        `authorization "${authorization}" is not this deployment's domain ("${publishDomain}"); the publish domain comes from the deployment, not from model parameters`,
      )
    }
    const pending = requirePendingPublish(exec, catalog, session as unknown as Session, 'catalog_register')
    if (retryOf !== undefined) {
      const validatedRetryOf = assertValidRetryOf(retryOf)
      // retryOf returns the original publication as-is: the source path is
      // never re-read and a missing record is a loud refusal, not a recompute.
      const published = await catalog.lookupPublication('register', validatedRetryOf)
      if (published === undefined) {
        throw new CatalogError('CATALOG_OPERATION_NOT_PUBLISHED', `call seq ${validatedRetryOf} has no published registration in this session`)
      }
      const { resource } = await catalog.readResourceBytes(published.resultRef, publishDomain, MAX_REGISTER_BYTES)
      return {
        status: 'succeeded',
        resource: {
          ref: resource.ref,
          version: resource.version,
          contentDigest: resource.contentDigest,
          schemaDigest: resource.schemaDigest,
          featureCount: resource.featureCount,
          geometryTypes: [...resource.geometryTypes],
          nativeCrs: resource.nativeCrs,
          coordinateConvention: resource.coordinateConvention,
          extent: resource.extent === null ? null : resource.extent.map(value => Math.round(value * 1e6) / 1e6),
        },
        feature_refs: [],
        total_feature_refs: 0,
        deduplicated: true,
        retry_of: retryOf,
        limitations: [
          'returned from the original publication; the source path was not re-read',
        ],
        meta: buildCatalogResultMeta({
          operation: 'register',
          resources: [{
            ref: resource.ref,
            contentDigest: resource.contentDigest,
            schemaDigest: resource.schemaDigest,
            nativeCrs: resource.nativeCrs,
            featureCount: resource.featureCount,
            authorization: resource.authorization,
          }],
        }),
      }
    }
    let nativeCrs: string
    let bytes: Uint8Array
    let sourceLabel: string
    let fetched: SpatialSearchResult | undefined
    if (online !== undefined) {
      const search = serviceOf<SpatialSearchService>(exec, SPATIAL_SEARCH_SERVICE)
      if (search === undefined) throw new SpatialError('SPATIAL_SERVICE_UNAVAILABLE', 'online registration requires the spatialSearch provider')
      fetched = await search.search(decodeJsonParam(online, 'online'), exec.signal)
      nativeCrs = fetched.nativeCrs
      bytes = Buffer.from(JSON.stringify(fetched.data))
      sourceLabel = `tianditu:${JSON.stringify(fetched.request)}`
    } else {
      if (path === undefined) throw new SpatialError('INVALID_ARGUMENT', 'a new registration requires a path or online query')
      nativeCrs = crs === undefined ? 'EPSG:4326' : crs
      if (!isWgs84FamilyCrs(nativeCrs)) assertCrsSupported(nativeCrs)
      const source: GeoSource = crs === undefined ? { path } : { path, crs }
      bytes = await readBoundedWorkspaceFile(source, exec, MAX_REGISTER_BYTES)
      sourceLabel = path
    }
    exec.signal.throwIfAborted()
    const { resource, featureRefs, deduplicated } = await catalog.register({
      ...(name === undefined ? {} : { name }),
      bytes,
      sourceLabel,
      nativeCrs,
      enforceWgs84Range: isWgs84FamilyCrs(nativeCrs),
      authorization: publishDomain,
      sessionId: session.id,
      sourceCallSeq: pending.callSeq,
    })
    const meta: JsonValue = buildCatalogResultMeta({
      operation: 'register',
      resources: [{
        ref: resource.ref,
        contentDigest: resource.contentDigest,
        schemaDigest: resource.schemaDigest,
        nativeCrs: resource.nativeCrs,
        featureCount: resource.featureCount,
        authorization: resource.authorization,
      }],
    })
    return {
      status: 'succeeded',
      resource: {
        ref: resource.ref,
        version: resource.version,
        contentDigest: resource.contentDigest,
        schemaDigest: resource.schemaDigest,
        featureCount: resource.featureCount,
        geometryTypes: [...resource.geometryTypes],
        nativeCrs: resource.nativeCrs,
        coordinateConvention: resource.coordinateConvention,
        extent: resource.extent === null ? null : resource.extent.map(value => Math.round(value * 1e6) / 1e6),
      },
      feature_refs: featureRefs.slice(0, 64).map(entry => ({
        feature_ref: entry.featureRef,
        original_id: entry.originalId,
        feature_index: entry.featureIndex,
      })),
      total_feature_refs: featureRefs.length,
      deduplicated,
      ...(fetched === undefined ? {} : {
        source: {
          provider: fetched.provider, retrieved_at: fetched.retrievedAt,
          request: JSON.parse(JSON.stringify(fetched.request)) as JsonValue,
          result_status: fetched.data.features.length === 0 ? 'empty' : 'found',
          total: fetched.total, has_more: fetched.hasMore, next_offset: fetched.nextOffset,
          ...(fetched.stitch === undefined ? {} : {
            coverage: fetched.stitch.coverage,
            pages_fetched: fetched.stitch.pagesFetched,
            tiles_fetched: fetched.stitch.tilesFetched,
            deduplicated_count: fetched.stitch.deduplicatedCount,
            truncated: fetched.stitch.truncated,
            ...(fetched.stitch.failedTiles.length === 0 ? {} : {
              failed_tiles: fetched.stitch.failedTiles.map(tile => ({
                ...(tile.bbox === undefined ? {} : { bbox: [...tile.bbox] }),
                offset: tile.offset,
                depth: tile.depth,
                code: tile.code,
                reason: tile.reason,
              })),
            }),
          }),
        },
        preview: fetched.data.features.slice(0, 5).map((feature, index) => ({
          feature_index: index, name: feature.properties.name ?? '', geometry_type: feature.geometry.type,
          ...(feature.geometry.type === 'Point' ? { point: [...feature.geometry.coordinates] } : {}),
        })),
      }),
      limitations: [
        ...(fetched?.limitations ?? []),
        'the registered copy is immutable: re-registering changed source bytes publishes a new version',
        'only Point/LineString/Polygon layers are display-supported; Multi* geometries analyze but are refused at map_add_layer',
      ],
      meta,
    }
  },
})

/** Maximum number of catalog refs accepted in a single `catalog_merge` call. */
const MAX_MERGE_REFS = 64

/** `catalog_merge`: combine two or more immutable catalog resources/artifacts into one unified resource. */
export const catalogMerge = defineTool({
  name: 'catalog_merge',
  description:
    'Merge two or more exact catalog resources or artifacts (`res-…@vN` / `art-…@vN`) from the same authorization '
    + 'domain into one new immutable catalog resource (`res-…@vN`) usable by map_add_layer and every spatial analysis '
    + 'tool. Useful for combining separate online queries, multiple regions, or recovered partial tiles into a single '
    + 'layer. Deduplicates identical POIs/features across inputs by default. Retry returns the original publication '
    + 'without recomputing.',
  parameters: {
    refs: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact catalog refs (`res-…@vN` or `art-…@vN`) to merge (2..64). Omit only for retry_of.',
    },
    name: { type: 'string', description: 'Stable resource name for the merged resource; re-merging under one name publishes the next version.' },
    deduplicate: { type: 'boolean', description: 'Deduplicate identical POIs/features across inputs by provider poi_id or normalized geometry + properties; defaults to true.' },
    authorization: { type: 'string', description: 'Authorization domain to publish under; defaults to the local domain.' },
    retry_of: { type: 'number', description: 'Seq of this session\'s original catalog_merge `tool/call` to retry: returns the already-published version without recomputing.' },
  },
  output: {
    schema: { type: 'json' },
    render: (_args, value) => renderCatalogJson(value),
    presentationMeta: (_args, value) => (value as { meta?: JsonValue }).meta ?? null,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted()
    const { refs, name, deduplicate, authorization, retry_of: retryOf } = args as {
      refs?: unknown
      name?: string
      deduplicate?: unknown
      authorization?: string
      retry_of?: number
    }
    const session = sessionOf(exec)
    const catalog = catalogServiceOf(exec)
    const publishDomain = catalog.deploymentDomain()
    if (authorization !== undefined && authorization !== publishDomain) {
      throw new SpatialError(
        'INVALID_ARGUMENT',
        `authorization "${authorization}" is not this deployment's domain ("${publishDomain}"); the publish domain comes from the deployment, not from model parameters`,
      )
    }
    const pending = requirePendingPublish(exec, catalog, session as Session, 'catalog_merge')
    if (retryOf !== undefined) {
      const validatedRetryOf = assertValidRetryOf(retryOf)
      if (refs !== undefined) {
        throw new SpatialError('INVALID_ARGUMENT', 'retry_of is mutually exclusive with refs')
      }
      const published = await catalog.lookupPublication('register', validatedRetryOf)
      if (published === undefined) {
        throw new CatalogError('CATALOG_OPERATION_NOT_PUBLISHED', `call seq ${validatedRetryOf} has no published registration in this session`)
      }
      const { resource } = await catalog.readResourceBytes(published.resultRef, publishDomain, MAX_REGISTER_BYTES)
      return {
        status: 'succeeded',
        resource: {
          ref: resource.ref,
          version: resource.version,
          contentDigest: resource.contentDigest,
          schemaDigest: resource.schemaDigest,
          featureCount: resource.featureCount,
          geometryTypes: [...resource.geometryTypes],
          nativeCrs: resource.nativeCrs,
          coordinateConvention: resource.coordinateConvention,
          extent: resource.extent === null ? null : resource.extent.map(value => Math.round(value * 1e6) / 1e6),
        },
        feature_refs: [],
        total_feature_refs: 0,
        deduplicated: true,
        retry_of: retryOf,
        limitations: [
          'returned from the original publication; source refs were not re-read',
        ],
        meta: buildCatalogResultMeta({
          operation: 'register',
          resources: [{
            ref: resource.ref,
            contentDigest: resource.contentDigest,
            schemaDigest: resource.schemaDigest,
            nativeCrs: resource.nativeCrs,
            featureCount: resource.featureCount,
            authorization: resource.authorization,
          }],
        }),
      }
    }
    if (!Array.isArray(refs) || refs.length < 2 || refs.length > MAX_MERGE_REFS
      || !refs.every(item => typeof item === 'string' && item.trim().length > 0)) {
      throw new SpatialError('INVALID_ARGUMENT', `catalog_merge requires refs to be an array of 2..${String(MAX_MERGE_REFS)} exact catalog refs`)
    }
    if (deduplicate !== undefined && typeof deduplicate !== 'boolean') {
      throw new SpatialError('INVALID_ARGUMENT', 'deduplicate must be a boolean')
    }
    const shouldDeduplicate = deduplicate ?? true
    const inputRefs = refs.map(item => item.trim())
    const mergedFeatures: GeoJsonFeatureCollection['features'] = []
    const seen = new Set<string>()
    const sourceCrsSet = new Set<string>()
    let inputFeatureCount = 0
    let deduplicatedFeatureCount = 0
    let reprojected = false

    for (const ref of inputRefs) {
      exec.signal.throwIfAborted()
      const parsed = parseCatalogRef(ref)
      const loaded = parsed.kind === 'artifact'
        ? await catalog.readArtifactBytes(ref, publishDomain)
        : await catalog.readResourceBytes(ref, publishDomain, MAX_REGISTER_BYTES)
      const sourceCrs = 'artifact' in loaded ? loaded.artifact.analysisCrs : loaded.resource.nativeCrs
      sourceCrsSet.add(sourceCrs)
      if (!isWgs84FamilyCrs(sourceCrs)) reprojected = true
      const collection = loadGeoJsonString(loaded.bytes, sourceCrs)
      for (const feature of collection.features) {
        inputFeatureCount += 1
        if (shouldDeduplicate) {
          const identity = poiFeatureIdentity({ geometry: feature.geometry, properties: feature.properties ?? null })
          if (seen.has(identity)) {
            deduplicatedFeatureCount += 1
            continue
          }
          seen.add(identity)
        }
        mergedFeatures.push(feature)
      }
    }

    const singleCrs = sourceCrsSet.size === 1 ? [...sourceCrsSet][0]! : undefined
    const nativeCrs = singleCrs !== undefined && isWgs84FamilyCrs(singleCrs) ? singleCrs : 'EPSG:4326'
    const bytes = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: mergedFeatures }), 'utf8')
    if (bytes.byteLength > MAX_REGISTER_BYTES) {
      throw new SpatialError('RESOURCE_TOO_LARGE', `merged resource payload exceeds the ${String(MAX_REGISTER_BYTES)} byte limit`)
    }
    exec.signal.throwIfAborted()
    const { resource, featureRefs, deduplicated } = await catalog.register({
      ...(name === undefined ? {} : { name }),
      bytes,
      sourceLabel: `merge:${inputRefs.join(',')}`,
      nativeCrs,
      enforceWgs84Range: true,
      authorization: publishDomain,
      sessionId: session.id,
      sourceCallSeq: pending.callSeq,
    })
    const meta: JsonValue = buildCatalogResultMeta({
      operation: 'register',
      resources: [{
        ref: resource.ref,
        contentDigest: resource.contentDigest,
        schemaDigest: resource.schemaDigest,
        nativeCrs: resource.nativeCrs,
        featureCount: resource.featureCount,
        authorization: resource.authorization,
      }],
    })
    return {
      status: 'succeeded',
      resource: {
        ref: resource.ref,
        version: resource.version,
        contentDigest: resource.contentDigest,
        schemaDigest: resource.schemaDigest,
        featureCount: resource.featureCount,
        geometryTypes: [...resource.geometryTypes],
        nativeCrs: resource.nativeCrs,
        coordinateConvention: resource.coordinateConvention,
        extent: resource.extent === null ? null : resource.extent.map(value => Math.round(value * 1e6) / 1e6),
      },
      feature_refs: featureRefs.slice(0, 64).map(entry => ({
        feature_ref: entry.featureRef,
        original_id: entry.originalId,
        feature_index: entry.featureIndex,
      })),
      total_feature_refs: featureRefs.length,
      deduplicated,
      merge: {
        input_refs: inputRefs,
        input_feature_count: inputFeatureCount,
        merged_feature_count: mergedFeatures.length,
        deduplicated_feature_count: deduplicatedFeatureCount,
        deduplicate: shouldDeduplicate,
        native_crs: nativeCrs,
      },
      limitations: [
        ...(reprojected ? ['projected input coordinates were normalized to WGS84 (EPSG:4326) during merge'] : []),
        ...(shouldDeduplicate
          ? ['cross-input duplicates were removed by provider poi_id or normalized geometry and properties']
          : ['deduplication was disabled; overlapping features across inputs were preserved verbatim']),
        'the registered copy is immutable: re-merging changed inputs publishes a new version',
      ],
      meta,
    }
  },
})

/** Shared parameter guidance for native and MCP resource discovery. */
export const CATALOG_RESOURCE_SEARCH_DESCRIPTION = 'Resource metadata filters: {} lists current versions; {name?,query?,fields?,geometry_type?,crs?,bbox?,time?:{from?,to?},include_versions?,limit?,offset?}. name is the exact registration name; query matches field names/geometry types/CRS, not feature values. fields requires all named fields. bbox is [minX,minY,maxX,maxY] and requires exact native crs; no implicit reprojection. time uses ISO timestamps and excludes unknown validity. limit 1–16 (default 8), offset defaults to 0; include_versions defaults to false. Pages are live, not a frozen query snapshot.'

/** `catalog_resolve`: discover resource metadata, resolve an exact version, or search semantic definitions. */
export const catalogResolve = defineTool({
  name: 'catalog_resolve',
  description:
    'Discover registered resource metadata with search, resolve one exact resource version with resource, or '
    + 'search governed semantic definitions with query. Choose exactly one branch. Discovery returns versioned '
    + 'candidates; exact resolution returns stable feature refs and a RetrievalBundle. This tool does not search online data.',
  parameters: {
    resource: { type: 'string', description: 'Exact resource ref, `res-…@vN`.' },
    search: { type: 'json', description: CATALOG_RESOURCE_SEARCH_DESCRIPTION },
    query: { type: 'string', description: 'Business-language query matched against semantic canonical names and aliases.' },
    applicability: { type: 'string', description: 'Optional applicability text filter for semantic search.' },
    limit: { type: 'number', description: 'Semantic candidate limit, from 1 to 32.' },
  },
  output: {
    schema: { type: 'json' },
    render: (_args, value) => renderCatalogJson(value),
    presentationMeta: (_args, value) => (value as { meta?: JsonValue }).meta ?? null,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted()
    const { resource, query, applicability, limit, search } = args as { resource?: string; query?: string; applicability?: string; limit?: number; search?: JsonValue }
    const catalog = catalogServiceOf(exec)
    if ([resource, query, search].filter(value => value !== undefined).length !== 1) {
      throw new SpatialError('INVALID_ARGUMENT', 'catalog_resolve requires exactly one of resource, query or search')
    }
    if (search !== undefined) {
      if (applicability !== undefined || limit !== undefined) {
        throw new SpatialError('INVALID_ARGUMENT', 'search uses search.limit; top-level limit and applicability belong to semantic query')
      }
      const result = await catalog.searchResources({ search: decodeJsonParam(search, 'search'), authorization: catalog.deploymentDomain() })
      exec.signal.throwIfAborted()
      return {
        status: 'succeeded',
        resources: result.resources.map(version => ({
          ...catalogResultResourceOf(version),
          fields: version.schemaFields.filter(field => field.name.length <= 256).slice(0, 16).map(field => ({ name: field.name, type: field.type })),
          total_fields: version.schemaFields.length,
          geometry_types: [...version.geometryTypes],
          extent: version.extent === null ? null : [...version.extent],
          extent_crs: version.nativeCrs,
          valid_time: version.validTime === null ? null : { ...version.validTime },
          registered_at: version.registeredAt,
        })),
        has_more: result.hasMore,
        next_offset: result.nextOffset,
        meta: buildCatalogResultMeta({ operation: 'resolve', resources: result.resources.map(catalogResultResourceOf) }),
      }
    }
    if (query !== undefined) {
      const result = await catalog.searchSemanticDefinitions({
        query,
        authorization: catalog.deploymentDomain(),
        ...(applicability === undefined ? {} : { applicability }),
        ...(limit === undefined ? {} : { limit }),
      })
      const meta: JsonValue = buildCatalogResultMeta({ operation: 'resolve', resources: [] })
      return {
        status: 'succeeded',
        query: result.query,
        semantic_definitions: JSON.parse(JSON.stringify(result.candidates)) as JsonValue,
        total: result.total,
        meta,
      }
    }
    if (resource === undefined) {
      throw new SpatialError('INVALID_ARGUMENT', 'catalog_resolve requires a resource ref')
    }
    const resolved = await catalog.resolve({ ref: resource, authorization: catalog.deploymentDomain() })
    const { resource: version, schema, featureRefs, totalFeatureRefs, bundle } = resolved
    const meta: JsonValue = buildCatalogResultMeta({
      operation: 'resolve',
      resources: [catalogResultResourceOf(version)],
    })
    return {
      status: 'succeeded',
      resource: catalogResultResourceOf(version),
      schema: {
        fields: schema.fields.map(field => ({ name: field.name, type: field.type })),
        geometryTypes: [...schema.geometryTypes],
        feature_count: schema.featureCount,
      },
      feature_refs: featureRefs.slice(0, 64).map(entry => ({
        feature_ref: entry.featureRef,
        original_id: entry.originalId,
        feature_index: entry.featureIndex,
      })),
      total_feature_refs: totalFeatureRefs,
      ...(resolved.semanticDefinitions.length === 0
        ? {}
        : { semantic_definitions: JSON.parse(JSON.stringify(resolved.semanticDefinitions)) as JsonValue }),
      // Plain-JSON projection of the frozen bundle (the record type is an
      // interface, which carries no implicit index signature for JsonValue).
      bundle: JSON.parse(JSON.stringify(bundle)) as JsonValue,
      meta,
    }
  },
})

/** The frozen presentation record one resource version projects into catalog results. */
function catalogResultResourceOf(version: {
  ref: string
  contentDigest: string
  schemaDigest: string
  nativeCrs: string
  featureCount: number
  authorization: string
}): CatalogResultResource {
  return {
    ref: version.ref,
    contentDigest: version.contentDigest,
    schemaDigest: version.schemaDigest,
    nativeCrs: version.nativeCrs,
    featureCount: version.featureCount,
    authorization: version.authorization,
  }
}

/**
 * `map_save`: the explicit cross-storage save. Order is fixed: confirm the
 * artifact/catalog bytes the current layers cite, then flush the session
 * prefix fixed at call time. The receipt covers only that fixed prefix —
 * never the save result itself — and reports file, catalog, and flush stages
 * independently instead of claiming cross-storage atomicity.
 */
export const mapSave = defineTool({
  name: 'map_save',
  description:
    'Durably save the current session\'s map: confirm the referenced resource/artifact bytes in the map store, '
    + 'then checkpoint the accepted session prefix. Returns a receipt with the covered sequence, the map revision, '
    + 'and each storage stage\'s independent status.',
  parameters: {
    map_revision: { type: 'number', description: 'Expected current map revision; a mismatch refuses the save before any I/O.' },
  },
  output: {
    schema: { type: 'json' },
    render: (_args, value) => renderCatalogJson(value),
    presentationMeta: (_args, value) => (value as { meta?: JsonValue }).meta ?? null,
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted()
    const { map_revision: mapRevision } = args as { map_revision?: number }
    const session = sessionOf(exec)
    const service = mapServiceOf(exec)
    const catalog = catalogServiceOf(exec)
    const sessions = exec.agent?.ctx.get('sessions') as { flush(session: Session): Promise<boolean> } | undefined
    if (sessions === undefined) throw new SpatialError('SPATIAL_SERVICE_UNAVAILABLE', 'session store service is unavailable in this process')

    const state: MapProjectionState = service.stateOf(session)
    if (mapRevision !== undefined && mapRevision !== state.revision) {
      throw new SpatialError('INVALID_ARGUMENT', `map_revision ${mapRevision} does not match the current revision ${state.revision}`)
    }
    // Fix the accepted prefix: everything appended through this call's own
    // tool/call. The save's own result appends later and is never covered.
    const durableThroughSeq = session.seq - 1
    if (!Number.isInteger(durableThroughSeq) || durableThroughSeq < 0) {
      throw new SpatialError('SPATIAL_SERVICE_UNAVAILABLE', 'the session log has no accepted prefix to save')
    }

    const citedRefs = [
      ...new Set(state.layers.flatMap(layer => [layer.artifactRef, layer.resourceRef].filter(ref => typeof ref === 'string'))),
    ]
    const confirmations = citedRefs.length > 0 ? await catalog.confirmDurability(citedRefs) : []
    const failed = confirmations.filter(entry => entry.status !== 'ok')
    if (failed.length > 0) {
      const recalled = failed.filter(entry => entry.status === 'recalled')
      const governed = failed.filter(entry => entry.status === 'revoked' || entry.status === 'tombstoned')
      // Revoked/tombstoned citations carry the copy-limit note; recalled
      // citations carry the recall boundary sentence instead — the two
      // governed refusals never share a promise.
      const notes: string[] = []
      if (governed.length > 0) {
        notes.push(`${governed.map(entry => `${entry.ref} is ${entry.status}`).join(', ')} — ${COPY_LIMIT_NOTE}`)
      }
      if (recalled.length > 0) {
        notes.push(`${recalled.map(entry => `${entry.ref} is recalled`).join(', ')} — ${RECALL_NOTE}`)
      }
      const governanceNote = notes.length > 0 ? `; ${notes.join('; ')}` : ''
      return saveFailure(exec, {
        durableThroughSeq,
        revision: state.revision,
        artifactStage: 'failed',
        sessionFlush: 'not-performed',
        confirmedRefs: confirmations.map(entry => `${entry.ref}:${entry.status}`),
        reason: `store objects not durable: ${failed.map(entry => `${entry.ref} (${entry.status})`).join(', ')}${governanceNote}`,
      })
    }

    let flushed: boolean
    try {
      flushed = await sessions.flush(session)
    } catch (error: unknown) {
      return saveFailure(exec, {
        durableThroughSeq,
        revision: state.revision,
        artifactStage: citedRefs.length > 0 ? 'confirmed' : 'not-checked',
        sessionFlush: 'failed',
        confirmedRefs: confirmations.map(entry => `${entry.ref}:${entry.status}`),
        reason: `session flush failed; the accepted state is preserved (${String(error instanceof Error ? error.message : error)})`,
      })
    }
    if (!flushed) {
      return saveFailure(exec, {
        durableThroughSeq,
        revision: state.revision,
        artifactStage: citedRefs.length > 0 ? 'confirmed' : 'not-checked',
        sessionFlush: 'failed',
        confirmedRefs: confirmations.map(entry => `${entry.ref}:${entry.status}`),
        reason: 'no persistence provider is enabled for this session; the accepted state is preserved',
      })
    }
    // The flushed checkpoint is a durable export of the cited bytes;
    // register one export copy per cited object so a later recall can name
    // this address. Registration is idempotent per holder, so repeated
    // saves of the same prefix stay one address.
    const citedKinds = new Map<string, 'artifact' | 'resource'>()
    for (const layer of state.layers) {
      if (layer.artifactRef !== undefined) citedKinds.set(layer.artifactRef, 'artifact')
      else if (layer.resourceRef !== undefined) citedKinds.set(layer.resourceRef, 'resource')
    }
    for (const [citedRef, objectKind] of citedKinds) {
      await catalog.registerCopy({
        objectKind,
        ref: citedRef,
        channel: 'export',
        holder: `checkpoint:${durableThroughSeq}`,
        sessionId: session.id,
      })
    }
    const meta: JsonValue = buildMapSaveReceiptMeta({
      durableThroughSeq,
      revision: state.revision,
      artifactStage: citedRefs.length > 0 ? 'confirmed' : 'not-checked',
      sessionFlush: 'confirmed',
      confirmedRefs: confirmations.map(entry => entry.ref),
    })
    return {
      saved: true,
      durable_through_seq: durableThroughSeq,
      revision: state.revision,
      artifact_stage: citedRefs.length > 0 ? 'confirmed' : 'not-checked',
      session_flush: 'confirmed',
      confirmed_refs: confirmations.map(entry => entry.ref),
      meta,
    }
  },
})

/** Build the failure receipt a non-throwing save failure returns. */
function saveFailure(
  exec: ToolRunContext,
  receipt: {
    durableThroughSeq: number
    revision: number
    artifactStage: MapSaveStageStatus
    sessionFlush: MapSaveStageStatus
    confirmedRefs: string[]
    reason: string
  },
): {
  saved: boolean
  reason: string
  durable_through_seq: number
  revision: number
  artifact_stage: MapSaveStageStatus
  session_flush: MapSaveStageStatus
  confirmed_refs: string[]
  meta: JsonValue
} {
  exec.signal.throwIfAborted()
  const meta: JsonValue = buildMapSaveReceiptMeta({
    durableThroughSeq: receipt.durableThroughSeq,
    revision: receipt.revision,
    artifactStage: receipt.artifactStage,
    sessionFlush: receipt.sessionFlush,
    confirmedRefs: receipt.confirmedRefs,
  })
  return {
    saved: false,
    reason: receipt.reason,
    durable_through_seq: receipt.durableThroughSeq,
    revision: receipt.revision,
    artifact_stage: receipt.artifactStage,
    session_flush: receipt.sessionFlush,
    confirmed_refs: receipt.confirmedRefs,
    meta,
  }
}
