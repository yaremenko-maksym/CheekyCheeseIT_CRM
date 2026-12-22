import 'reflect-metadata'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Type } from '@nestjs/common'
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants'
import { ROLES_KEY } from '../../common/decorators/roles.decorator'

/**
 * Every HTTP handler reachable from a root module's `@Module` graph, read from decorator metadata
 * only: no DI compile, so nothing connects. Shared by the app-wide access sweeps
 * (`manager-deny.roles-sweep.unit.spec.ts`, `endpoint-access.decisions.unit.spec.ts`).
 */

export type Ctor = Type<object>

export interface Handler {
  /** `Controller.method` */
  key: string
  ctor: Ctor
  method: string
  handler: (...args: unknown[]) => unknown
}

export function collectControllers(root: unknown): Ctor[] {
  const seen = new Set<unknown>()
  const controllers = new Set<Ctor>()
  const visit = (entry: unknown): void => {
    if (!entry) return
    // forwardRef(() => X)
    if (typeof entry === 'object' && 'forwardRef' in entry) {
      visit((entry as { forwardRef: () => unknown }).forwardRef())
      return
    }
    // Dynamic module `{ module: X, controllers?, imports? }`
    if (typeof entry === 'object' && 'module' in entry) {
      const dyn = entry as { module: unknown; controllers?: Ctor[]; imports?: unknown[] }
      for (const c of dyn.controllers ?? []) controllers.add(c)
      for (const i of dyn.imports ?? []) visit(i)
      visit(dyn.module)
      return
    }
    if (typeof entry !== 'function' || seen.has(entry)) return
    seen.add(entry)
    const own = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, entry) ?? []) as Ctor[]
    for (const c of own) controllers.add(c)
    const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, entry) ?? []) as unknown[]
    for (const i of imports) visit(i)
  }
  visit(root)
  return [...controllers]
}

export function collectHandlers(root: unknown): Handler[] {
  const out: Handler[] = []
  for (const ctor of collectControllers(root)) {
    const proto = ctor.prototype as Record<string, unknown>
    for (const method of Object.getOwnPropertyNames(proto)) {
      if (method === 'constructor') continue
      const handler = proto[method]
      if (typeof handler !== 'function') continue
      if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue
      if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue
      out.push({
        key: `${ctor.name}.${method}`,
        ctor,
        method,
        handler: handler as (...args: unknown[]) => unknown,
      })
    }
  }
  return out
}

/** `Reflector.getAllAndOverride` semantics: the handler's value wins over the class value. */
export function metadataOf<T>(key: string, h: Pick<Handler, 'ctor' | 'handler'>): T | undefined {
  const own = Reflect.getMetadata(key, h.handler) as T | undefined
  return own !== undefined ? own : (Reflect.getMetadata(key, h.ctor) as T | undefined)
}

/** The guard classes bound with `@UseGuards` on the handler or its class. */
export function guardsOf(h: Pick<Handler, 'ctor' | 'handler'>): unknown[] {
  return [
    ...((Reflect.getMetadata(GUARDS_METADATA, h.handler) ?? []) as unknown[]),
    ...((Reflect.getMetadata(GUARDS_METADATA, h.ctor) ?? []) as unknown[]),
  ]
}

/**
 * `Controller.method` -> its sorted roles joined by `,`, for every handler whose `@Roles` list
 * `rolesGuard` enforces. Keys sorted, so the map serialises to a stable file.
 */
export function roleLists(
  handlers: readonly Handler[],
  rolesGuard: unknown,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const h of [...handlers].sort((a, b) => a.key.localeCompare(b.key))) {
    const roles = metadataOf<string[]>(ROLES_KEY, h) ?? []
    if (roles.length > 0 && guardsOf(h).includes(rolesGuard))
      out[h.key] = [...roles].sort().join(',')
  }
  return out
}

/**
 * The reviewed role lists. `endpoint-access.decisions.unit.spec.ts` fails when the code drifts
 * from this file, and the HTTP matrix takes each handler's denied roles from it, so a widened
 * `@Roles` shows up both as a diff here and as a real non-403. Rewrite it with
 * `UPDATE_ENDPOINT_ROLES_PIN=1 pnpm exec vitest run src/endpoint-access.decisions.unit.spec.ts`.
 */
export const ROLES_PIN_FILE = join(__dirname, 'endpoint-roles.pin.json')

export const readRolesPin = (): Record<string, string> =>
  JSON.parse(readFileSync(ROLES_PIN_FILE, 'utf8')) as Record<string, string>

export const writeRolesPin = (lists: Record<string, string>): void =>
  writeFileSync(ROLES_PIN_FILE, JSON.stringify(lists, null, 2) + '\n')
