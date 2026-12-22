/**
 * Node-half Cordis plugin (host plane): the deployment's connection
 * configuration surface. Three optional blocks declare named connections —
 * `postgis`, `objectStores`, and `cogs` — and every declaration is validated
 * at load: id shape and global uniqueness, endpoint shape, TLS-mode and
 * addressing enums, bounded timeouts, the total connection count, and every
 * credential reference (the `*Env` fields) must resolve to a non-empty
 * environment variable at load. Any violation fails the plugin load loudly;
 * nothing silently degrades to another endpoint. Credential values are
 * resolved once, held in memory for the process lifetime, and never enter
 * config defaults, logs, error text, or summaries.
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, isCredentialRefName, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import {
  LBS_KEYRING_SERVICE, vendorForRef,
  type LbsKeyringConsumerFace,
} from '@map-harness/lbs-keyring/contract'
import z from '@deepseek-ai/schemastery'
import { ConnectError } from './errors.ts'
import { createSpatialSearch, resolveSearchConfig, SearchError } from './search.ts'
import { createSpatialFootprints, resolveFootprintsConfig } from './footprints.ts'
import { SPATIAL_FOOTPRINTS_SERVICE, type FootprintsConfig } from './footprints-contract.ts'
import { SPATIAL_SEARCH_SERVICE, type SpatialSearchConfig, type SpatialSearchSpec } from './search-contract.ts'
import {
  MAX_CONNECTIONS,
  cogSpecProblem,
  connectionIdProblem,
  objectStoreSpecProblem,
  postgresSpecProblem,
  type CogConnectionSpec,
  type ConnectionKind,
  type ObjectStoreConnectionSpec,
  type PostgresConnectionSpec,
} from './contract.ts'
import { verifyCog, type CogCredentials } from './cog.ts'
import { verifyObjectStore, type ObjectStoreCredentials } from './objectstore.ts'
import { verifyPostgres, type PostgresCredentials } from './postgres.ts'
import {
  importReadOnlyWithDuckDb,
  type ConnectCatalogRouter,
  type DuckDbImportOptions,
  type DuckDbImportRequest,
  type ImportConnectionSecretProvider,
} from './duckdb-import.ts'
import { SPATIAL_CONNECT_SERVICE, type ConnectionSummary, type SpatialConnectService } from './service.ts'

/** Ids may not collide across kinds; the plugin owns the global namespace. */
interface ResolvedConnection {
  readonly kind: ConnectionKind
  readonly spec: PostgresConnectionSpec | ObjectStoreConnectionSpec | CogConnectionSpec
  readonly credentials: PostgresCredentials | ObjectStoreCredentials | CogCredentials
}

/** Endpoint override root validation: an `http(s)` host root without path, query, or userinfo. */
const HTTP_ROOT = z.string().pattern(/^https?:\/\/(?![^/?#]*@)[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[1-9][0-9]{0,4})?$/i)

/** Plugin config for the three connection blocks. */
export interface SpatialConnectPluginConfig {
  /** Optional Tianditu retrieval declaration; absent exposes an explicit unconfigured search service. */
  tianditu?: SpatialSearchConfig | null
  /** Building-footprint source for AOI refinement; null disables, absent uses the public OSM Overpass default. */
  footprints?: FootprintsConfig | null
  /** Declared PostGIS connections. */
  postgis?: {
    id: string
    host: string
    port?: number
    database: string
    user: string
    /** Environment-variable name holding the role password; never a value. */
    passwordEnv?: string
    ssl?: 'disable' | 'prefer' | 'require'
    timeoutMs?: number
  }[]
  /** Declared S3-compatible object-store connections. */
  objectStores?: {
    id: string
    endpoint: string
    region: string
    bucket: string
    /** Environment-variable name holding the access key id. */
    accessKeyIdEnv?: string
    /** Environment-variable name holding the secret access key. */
    secretAccessKeyEnv?: string
    /** Environment-variable name holding a session token. */
    sessionTokenEnv?: string
    addressing?: 'path' | 'virtual-hosted'
    timeoutMs?: number
  }[]
  /** Declared COG connections. */
  cogs?: {
    id: string
    url: string
    /** Environment-variable name holding a bearer token. */
    tokenEnv?: string
    timeoutMs?: number
  }[]
}

/** Default environment variable name holding the PostGIS role password. */
export const DEFAULT_POSTGRES_PASSWORD_ENV = 'SPATIAL_CONNECT_POSTGRES_PASSWORD'
/** Default environment variable name holding the S3 access key id. */
export const DEFAULT_S3_ACCESS_KEY_ID_ENV = 'SPATIAL_CONNECT_S3_ACCESS_KEY_ID'
/** Default environment variable name holding the S3 secret access key. */
export const DEFAULT_S3_SECRET_ACCESS_KEY_ENV = 'SPATIAL_CONNECT_S3_SECRET_ACCESS_KEY'
/** Default environment variable name holding the COG bearer token. */
export const DEFAULT_COG_TOKEN_ENV = 'SPATIAL_CONNECT_COG_TOKEN'

/** Loader config schema; validation failures fail the plugin at load. */
export const Config: z<SpatialConnectPluginConfig> = z.object({
  tianditu: z.union([z.const(null), z.object({
    apiKeyEnv: z.string().role('credential-ref'),
    baseUrl: z.string(),
    timeoutMs: z.number(),
    maxResponseBytes: z.number(),
    maxConcurrent: z.number(),
    maxCoordinates: z.number(),
    splitThreshold: z.number(),
    minCellSpanDeg: z.number(),
    maxTileDepth: z.number(),
    maxRetries: z.number(),
    retryDelayMs: z.number(),
  })]).default(null),
  /** Building-footprint source for AOI refinement; null disables, omitted uses the public OSM Overpass default. */
  footprints: z.union([z.const(null), z.object({
    baseUrl: z.string(),
    timeoutMs: z.number(),
    maxResponseBytes: z.number(),
    maxConcurrent: z.number(),
    maxRetries: z.number(),
    licence: z.string(),
    attribution: z.string(),
  })]).default({}),
  postgis: z.array(z.object({
    id: z.string().required(),
    host: z.string().required(),
    port: z.number().min(1).max(65535),
    database: z.string().required(),
    user: z.string().required(),
    passwordEnv: z.string().role('credential-ref').default(DEFAULT_POSTGRES_PASSWORD_ENV),
    ssl: z.union(['disable', 'prefer', 'require']).default('prefer'),
    timeoutMs: z.number().min(1000).max(60000),
  })),
  objectStores: z.array(z.object({
    id: z.string().required(),
    endpoint: HTTP_ROOT.required(),
    region: z.string().required(),
    bucket: z.string().required(),
    accessKeyIdEnv: z.string().role('credential-ref').default(DEFAULT_S3_ACCESS_KEY_ID_ENV),
    secretAccessKeyEnv: z.string().role('credential-ref').default(DEFAULT_S3_SECRET_ACCESS_KEY_ENV),
    sessionTokenEnv: z.string().role('credential-ref'),
    addressing: z.union(['path', 'virtual-hosted']).default('path'),
    timeoutMs: z.number().min(1000).max(60000),
  })),
  cogs: z.array(z.object({
    id: z.string().required(),
    url: z.string().pattern(/^https?:\/\//i).required(),
    tokenEnv: z.string().role('credential-ref'),
    timeoutMs: z.number().min(1000).max(60000),
  })),
})

/** Resolve one credential reference at load; missing or empty fails loud. */
function resolveCredential(kind: ConnectionKind, id: string, envName: string, env: NodeJS.ProcessEnv): string {
  const value = env[envName]
  if (value === undefined || value.length === 0) {
    throw new ConnectError('CONNECT_CREDENTIAL_MISSING', `connection ${id} (${kind}) references ${envName}, which is not set in the environment; set it in the deployment environment (values never enter config)`)
  }
  return value
}

/**
 * Build the resolved-connection registry from config and the environment.
 * Exported for the service tests; the plugin is the only production caller.
 * @param config - validated plugin config.
 * @param env - the environment credentials resolve through.
 * @returns the registry keyed by connection id.
 * @throws when a declaration is invalid, an id collides, or a credential reference resolves to nothing.
 */
export function resolveConnections(config: SpatialConnectPluginConfig, env: NodeJS.ProcessEnv): Map<string, ResolvedConnection> {
  const registry = new Map<string, ResolvedConnection>()
  const declare = (kind: ConnectionKind, spec: PostgresConnectionSpec | ObjectStoreConnectionSpec | CogConnectionSpec, credentials: PostgresCredentials | ObjectStoreCredentials | CogCredentials): void => {
    const idProblem = connectionIdProblem(spec.id)
    if (idProblem !== undefined) {
      throw new ConnectError('CONNECT_CONFIG_INVALID', idProblem)
    }
    if (registry.has(spec.id)) {
      throw new ConnectError('CONNECT_CONFIG_INVALID', `connection id ${spec.id} is declared more than once; ids are global across kinds`)
    }
    if (registry.size >= MAX_CONNECTIONS) {
      throw new ConnectError('CONNECT_CONFIG_INVALID', `at most ${String(MAX_CONNECTIONS)} connections may be declared`)
    }
    registry.set(spec.id, { kind, spec, credentials })
  }

  for (const declared of config.postgis ?? []) {
    const spec: PostgresConnectionSpec = {
      id: declared.id,
      host: declared.host,
      ...(declared.port === undefined ? {} : { port: declared.port }),
      database: declared.database,
      user: declared.user,
      passwordEnv: declared.passwordEnv ?? DEFAULT_POSTGRES_PASSWORD_ENV,
      ssl: declared.ssl ?? 'prefer',
      ...(declared.timeoutMs === undefined ? {} : { timeoutMs: declared.timeoutMs }),
    }
    const problem = postgresSpecProblem(spec)
    if (problem !== undefined) throw new ConnectError('CONNECT_CONFIG_INVALID', `postgis connection ${declared.id}: ${problem}`)
    declare('postgis', spec, { password: resolveCredential('postgis', spec.id, spec.passwordEnv, env) })
  }
  for (const declared of config.objectStores ?? []) {
    const spec: ObjectStoreConnectionSpec = {
      id: declared.id,
      endpoint: declared.endpoint,
      region: declared.region,
      bucket: declared.bucket,
      accessKeyIdEnv: declared.accessKeyIdEnv ?? DEFAULT_S3_ACCESS_KEY_ID_ENV,
      secretAccessKeyEnv: declared.secretAccessKeyEnv ?? DEFAULT_S3_SECRET_ACCESS_KEY_ENV,
      ...(declared.sessionTokenEnv === undefined ? {} : { sessionTokenEnv: declared.sessionTokenEnv }),
      addressing: declared.addressing ?? 'path',
      ...(declared.timeoutMs === undefined ? {} : { timeoutMs: declared.timeoutMs }),
    }
    const problem = objectStoreSpecProblem(spec)
    if (problem !== undefined) throw new ConnectError('CONNECT_CONFIG_INVALID', `object-store connection ${declared.id}: ${problem}`)
    const sessionToken = declared.sessionTokenEnv === undefined ? undefined : resolveCredential('object-storage', spec.id, declared.sessionTokenEnv, env)
    declare('object-storage', spec, {
      accessKeyId: resolveCredential('object-storage', spec.id, spec.accessKeyIdEnv, env),
      secretAccessKey: resolveCredential('object-storage', spec.id, spec.secretAccessKeyEnv, env),
      ...(sessionToken === undefined ? {} : { sessionToken }),
    })
  }
  for (const declared of config.cogs ?? []) {
    const spec: CogConnectionSpec = {
      id: declared.id,
      url: declared.url,
      ...(declared.tokenEnv === undefined ? {} : { tokenEnv: declared.tokenEnv }),
      ...(declared.timeoutMs === undefined ? {} : { timeoutMs: declared.timeoutMs }),
    }
    const problem = cogSpecProblem(spec)
    if (problem !== undefined) throw new ConnectError('CONNECT_CONFIG_INVALID', `cog connection ${declared.id}: ${problem}`)
    const token = declared.tokenEnv === undefined ? undefined : resolveCredential('cog', spec.id, declared.tokenEnv, env)
    declare('cog', spec, token === undefined ? {} : { token })
  }
  return registry
}

/** Endpoint identity for one summary (credential names only, never values). */
function summaryEndpoint(kind: ConnectionKind, spec: PostgresConnectionSpec | ObjectStoreConnectionSpec | CogConnectionSpec): string {
  if (kind === 'postgis') {
    const postgis = spec as PostgresConnectionSpec
    return `postgres://${postgis.user}@${postgis.host}:${String(postgis.port ?? 5432)}/${postgis.database} (passwordEnv ${postgis.passwordEnv}, ssl ${postgis.ssl})`
  }
  if (kind === 'object-storage') {
    const store = spec as ObjectStoreConnectionSpec
    return `${store.endpoint}/${store.bucket}/ (region ${store.region}, ${store.addressing}, keys ${store.accessKeyIdEnv}/${store.secretAccessKeyEnv}${store.sessionTokenEnv === undefined ? '' : `/${store.sessionTokenEnv}`})`
  }
  const cog = spec as CogConnectionSpec
  return `${cog.url}${cog.tokenEnv === undefined ? '' : ` (tokenEnv ${cog.tokenEnv})`}`
}

/** Function-plugin name under the Loader. */
export const name = '@map-harness/spatial-connect'

/** No host services are required: the plugin owns config validation and its service only. */
export const inject: string[] = []

/**
 * Build the service face over one resolved registry; exported so tests and
 * future hosts construct it without a Cordis context.
 * @param registry - the resolved connections keyed by id.
 * @param getCatalog - optional catalog router lookup for read-only DuckDB imports.
 * @returns the `spatialConnect` service.
 */
export function buildSpatialConnectService(
  registry: Map<string, ResolvedConnection>,
  getCatalog?: () => ConnectCatalogRouter | undefined,
): SpatialConnectService {
  const secretProvider: ImportConnectionSecretProvider = {
    resolve(connectionId) {
      const resolved = registry.get(connectionId)
      if (resolved === undefined) return undefined
      if (resolved.kind === 'postgis') {
        const spec = resolved.spec as PostgresConnectionSpec
        const creds = resolved.credentials as PostgresCredentials
        return {
          kind: resolved.kind,
          spec: { host: spec.host, port: spec.port, database: spec.database, user: spec.user, ssl: spec.ssl },
          secrets: [creds.password],
          envValues: { password: creds.password },
        }
      }
      if (resolved.kind === 'object-storage') {
        const spec = resolved.spec as ObjectStoreConnectionSpec
        const creds = resolved.credentials as ObjectStoreCredentials
        return {
          kind: resolved.kind,
          spec: {
            bucket: spec.bucket,
            endpoint: spec.endpoint,
            region: spec.region,
            addressing: spec.addressing,
          },
          secrets: [creds.secretAccessKey, ...(creds.sessionToken === undefined ? [] : [creds.sessionToken])],
          envValues: {
            accessKeyId: creds.accessKeyId,
            secretAccessKey: creds.secretAccessKey,
            ...(creds.sessionToken === undefined ? {} : { sessionToken: creds.sessionToken }),
          },
        }
      }
      const creds = resolved.credentials as CogCredentials
      return {
        kind: resolved.kind,
        spec: {},
        secrets: creds.token === undefined ? [] : [creds.token],
        envValues: { bearerToken: creds.token },
      }
    },
  }
  return {
    specs: [...registry.values()].map(connection => connection.spec),
    listConnections(): readonly ConnectionSummary[] {
      return [...registry.values()].map(connection => ({
        id: connection.spec.id,
        kind: connection.kind,
        endpoint: summaryEndpoint(connection.kind, connection.spec),
      }))
    },
    async verifyConnection(id, options = {}) {
      const connection = registry.get(id)
      if (connection === undefined) {
        throw new ConnectError('CONNECT_UNKNOWN_CONNECTION', `no declared connection carries id ${id}; listConnections() names the declared set`)
      }
      if (options.signal?.aborted === true) {
        throw new ConnectError('CONNECT_ABORTED', `verification of ${id} was aborted before the exchange started`)
      }
      if (connection.kind === 'postgis') {
        return await verifyPostgres(connection.spec as PostgresConnectionSpec, connection.credentials as PostgresCredentials, options)
      }
      if (connection.kind === 'object-storage') {
        return await verifyObjectStore(connection.spec as ObjectStoreConnectionSpec, connection.credentials as ObjectStoreCredentials, options)
      }
      return await verifyCog(connection.spec as CogConnectionSpec, connection.credentials as CogCredentials, options)
    },
    async importReadOnly(request: DuckDbImportRequest, options: DuckDbImportOptions = {}) {
      return await importReadOnlyWithDuckDb(request, secretProvider, getCatalog?.(), options)
    },
  }
}

/**
 * Every credential reference the config declares, so the overlay resolves
 * each through the seam once before the synchronous resolution walks them.
 * @param config - validated plugin config.
 * @returns the deduplicated set of credential-reference names.
 */
function declaredCredentialRefs(config: SpatialConnectPluginConfig): Set<string> {
  const names = new Set<string>()
  for (const declared of config.postgis ?? []) names.add(declared.passwordEnv ?? DEFAULT_POSTGRES_PASSWORD_ENV)
  for (const declared of config.objectStores ?? []) {
    names.add(declared.accessKeyIdEnv ?? DEFAULT_S3_ACCESS_KEY_ID_ENV)
    names.add(declared.secretAccessKeyEnv ?? DEFAULT_S3_SECRET_ACCESS_KEY_ENV)
    if (declared.sessionTokenEnv !== undefined) names.add(declared.sessionTokenEnv)
  }
  for (const declared of config.cogs ?? []) {
    if (declared.tokenEnv !== undefined) names.add(declared.tokenEnv)
  }
  if (config.tianditu !== undefined && config.tianditu !== null) {
    names.add(config.tianditu.apiKeyEnv ?? 'TIANDITU_API_KEY')
  }
  return names
}

/**
 * Synthesize the env layer the resolvers read: each declared reference
 * resolves through the credentials seam first so a stored key reaches the
 * connections; unset references fall through to the ambient environment.
 * @param config - validated plugin config.
 * @param env - the ambient environment the seam overlays.
 * @param credentials - optional credential seam.
 * @param keyring - optional LBS key pool seam.
 * @returns the env view `resolveConnections` and `resolveSearchConfig` read.
 */
export async function resolveCredentialEnv(
  config: SpatialConnectPluginConfig,
  env: NodeJS.ProcessEnv,
  credentials: CredentialProvider | undefined,
  keyring?: LbsKeyringConsumerFace | undefined,
): Promise<NodeJS.ProcessEnv> {
  if (credentials === undefined && keyring === undefined) return env
  const overlay: NodeJS.ProcessEnv = { ...env }
  for (const name of declaredCredentialRefs(config)) {
    if (!isCredentialRefName(name)) continue
    const vendorId = vendorForRef(name)
    if (keyring !== undefined && vendorId !== undefined) {
      const selection = await keyring.select(vendorId, 'catalog')
      if (selection !== undefined) {
        overlay[name] = selection.value
        continue
      }
    }
    if (credentials === undefined) continue
    const resolved = await credentials.resolve(credentialRef(name))
    if (resolved !== undefined) overlay[name] = resolved.value
  }
  return overlay
}

/**
 * Host plugin body: validate and resolve every declared connection, then
 * provide the service for the process lifetime.
 * @param ctx - the host root context receiving the service.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: SpatialConnectPluginConfig): Promise<void> {
  const credentials = ctx.get('credentials', false)
  const keyring: LbsKeyringConsumerFace | undefined = ctx.get(LBS_KEYRING_SERVICE, false)
  const env = await resolveCredentialEnv(config, process.env, credentials, keyring)
  const registry = resolveConnections(config, env)
  const service = buildSpatialConnectService(
    registry,
    () => ctx.get('spatialCatalog', false) as ConnectCatalogRouter | undefined,
  )
  const search = createSpatialSearch(async () => await resolveSearchSpecWithKeyring(config, process.env, credentials, keyring))

  /**
   * Resolve one per-attempt Tianditu search spec: selects a healthy slot from
   * `lbsKeyring` when present and attaches its health reporter so multi-page
   * and tiled retrievals rotate away from rate-limited or denied keys.
   * When no credential resolves, returns undefined so callers get explicit
   * `SEARCH_NOT_CONFIGURED` instead of failing plugin load.
   * @param pluginConfig - validated plugin config.
   * @param ambientEnv - ambient environment fallback.
   * @param credProvider - optional credentials seam.
   * @param keyPool - optional LBS key pool seam.
   * @returns the per-attempt search spec, or undefined when unconfigured.
   */
  async function resolveSearchSpecWithKeyring(
    pluginConfig: SpatialConnectPluginConfig,
    ambientEnv: NodeJS.ProcessEnv,
    credProvider: CredentialProvider | undefined,
    keyPool: LbsKeyringConsumerFace | undefined,
  ): Promise<SpatialSearchSpec | undefined> {
    if (pluginConfig.tianditu === undefined || pluginConfig.tianditu === null) return undefined
    const refName = pluginConfig.tianditu.apiKeyEnv ?? 'TIANDITU_API_KEY'
    const overlay: NodeJS.ProcessEnv = { ...ambientEnv }
    let reportOutcome: SpatialSearchSpec['reportOutcome']
    if (isCredentialRefName(refName)) {
      const vendorId = vendorForRef(refName)
      let resolvedFromKeyring = false
      if (keyPool !== undefined && vendorId !== undefined) {
        const selection = await keyPool.select(vendorId)
        if (selection !== undefined) {
          overlay[refName] = selection.value
          resolvedFromKeyring = true
          reportOutcome = async outcome => {
            await keyPool.report({ vendorId, slotId: selection.slot.id, outcome })
          }
        }
      }
      if (!resolvedFromKeyring && credProvider !== undefined) {
        const resolved = await credProvider.resolve(credentialRef(refName))
        if (resolved !== undefined) overlay[refName] = resolved.value
      }
    }
    try {
      const resolved = resolveSearchConfig(pluginConfig.tianditu, overlay)
      return reportOutcome === undefined ? resolved : { ...resolved, reportOutcome }
    } catch (error) {
      if (error instanceof SearchError && error.code === 'SEARCH_NOT_CONFIGURED') return undefined
      throw error
    }
  }

  const footprints = createSpatialFootprints(config.footprints === null ? undefined : resolveFootprintsConfig(config.footprints))

  ctx.effect(function* () {
    yield () => search.close()
    yield () => footprints.close()
    yield ctx.reflect.provide(SPATIAL_CONNECT_SERVICE, service)
    yield ctx.reflect.provide(SPATIAL_SEARCH_SERVICE, search)
    yield ctx.reflect.provide(SPATIAL_FOOTPRINTS_SERVICE, footprints)
  }, '@map-harness/spatial-connect: services')
}
