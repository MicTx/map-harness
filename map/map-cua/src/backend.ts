/**
 * The map CUA backend for `installCua`: an in-process channel per connection,
 * map guidance, capabilities, and permission parameters. Ports are either one
 * static set or a factory that binds them to the connection's owning Agent.
 * @module @map-harness/map-cua/backend
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CuaBackend } from '@deepseek-ai/dsh-cua'
import { createMapChannel } from './channel.ts'
import { createMapHandler, type MapCuaPorts, type MapHandlerLimits } from './handler.ts'
import { mapGuidance } from './guidance.ts'
import { MAP_CUA_CAPABILITIES } from './surface.ts'

/** Backend settings: the traversal limits of a getState read that omits maxElements or maxDepth. */
export type MapCuaConfig = MapHandlerLimits

/**
 * Bind host ports to one connection. The upstream host passes the Agent that
 * owns the connection, so a factory can resolve session-bound map services
 * from it; a connection without an owner receives `undefined`.
 */
export type MapCuaPortFactory = (agent: Agent | undefined) => MapCuaPorts

/** Helper path the backend reports; nothing is spawned because the channel is in-process. */
export const MAP_CUA_HELPER_PATH = 'map-cua-in-process'

/**
 * Create the map CUA backend for `installCua`.
 * @param ports - Host ports for viewport capture, map action dispatch, and snapshot reads, fixed or bound per connection.
 * @param config - Traversal limits for getState reads that omit their own.
 * @returns The backend: an in-process channel per connection, map guidance, capabilities, and permission parameters.
 */
export function createMapCuaBackend(ports: MapCuaPorts | MapCuaPortFactory, config: MapCuaConfig): CuaBackend {
  const portsFor = (agent: Agent | undefined): MapCuaPorts => typeof ports === 'function' ? ports(agent) : ports
  return {
    helperPath: MAP_CUA_HELPER_PATH,
    createChannel: (_owner, native, agent) => createMapChannel(createMapHandler(portsFor(agent), config), {
      maxRequestBytes: native.maxRequestBytes,
      maxResponseBytes: native.maxResponseBytes,
    }).channel,
    disposeNative: async () => {},
    getGuidance: mapGuidance,
    capabilities: MAP_CUA_CAPABILITIES,
    permissionParameters: (_method, permission, locale) => ({ permission, locale }),
  }
}
