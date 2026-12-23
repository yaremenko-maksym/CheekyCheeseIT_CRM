import 'reflect-metadata'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RequestMethod, type Type } from '@nestjs/common'
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import { ROLES_KEY } from '../../common/decorators/roles.decorator'

/**
 * Every HTTP handler reachable from a root module's `@Module` graph, read from decorator metadata
 * only: no DI compile, so nothing connects. Shared by the app-wide access sweeps
 * (`manager-deny.roles-sweep.unit.spec.ts`, `endpoint-access.decisions.unit.spec.ts`) and the HTTP
 * role matrix, which checks this walk against the routes Fastify really serves.
 */

export type Ctor = Type<object>

export interface Handler {
  /** `Controller.method` */
  key: string
  ctor: Ctor
  method: string
  handler: (...args: unknown[]) => unknown
}

/** The classes (or `{ provide, useClass }` entries) a module graph lists under `key`. */
function collectModuleEntries(root: unknown, key: 'controllers' | 'providers'): unknown[] {
  const seen = new Set<unknown>()
  const out = new Set<unknown>()
  const visit = (entry: unknown): void => {
    if (!entry) return
    // forwardRef(() => X)
    if (typeof entry === 'object' && 'forwardRef' in entry) {
      visit((entry as { forwardRef: () => unknown }).forwardRef())
      return
    }
    // Dynamic module `{ module: X, controllers?, providers?, imports? }`
    if (typeof entry === 'object' && 'module' in entry) {
      const dyn = entry as { module: unknown; imports?: unknown[] } & {
        [k in typeof key]?: unknown[]
      }
      for (const c of dyn[key] ?? []) out.add(c)
      for (const i of dyn.imports ?? []) visit(i)
      visit(dyn.module)
      return
    }
    if (typeof entry !== 'function' || seen.has(entry)) return
    seen.add(entry)
    for (const c of (Reflect.getMetadata(key, entry) ?? []) as unknown[]) out.add(c)
    const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, entry) ?? []) as unknown[]
    for (const i of imports) visit(i)
  }
  visit(root)
  return [...out]
}

export const collectControllers = (root: unknown): Ctor[] =>
  collectModuleEntries(root, 'controllers') as Ctor[]

/** Provider classes of the graph: a class entry, or the `useClass` of a `{ provide }` entry. */
export const collectProviderClasses = (root: unknown): Ctor[] =>
  collectModuleEntries(root, 'providers').flatMap((p) => {
    if (typeof p === 'function') return [p as Ctor]
    if (p && typeof p === 'object' && 'useClass' in p) return [(p as { useClass: Ctor }).useClass]
    return []
  })

/**
 * Method names on the prototype chain, subclass first, as Nest's `MetadataScanner` walks it: an
 * inherited handler is served, so it is walked too.
 */
export function methodNames(ctor: Ctor): string[] {
  const names = new Set<string>()
  for (
    let proto: object | null = ctor.prototype as object;
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto) as object | null
  )
    for (const name of Object.getOwnPropertyNames(proto))
      if (name !== 'constructor') names.add(name)
  return [...names]
}

/** The route handlers of one controller class. */
export function handlersOf(ctor: Ctor): Handler[] {
  const proto = ctor.prototype as Record<string, unknown>
  return methodNames(ctor).flatMap((method) => {
    const handler = proto[method]
    if (typeof handler !== 'function') return []
    if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) return []
    if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) return []
    return [
      {
        key: `${ctor.name}.${method}`,
        ctor,
        method,
        handler: handler as (...args: unknown[]) => unknown,
      },
    ]
  })
}

export const collectHandlers = (root: unknown): Handler[] =>
  collectControllers(root).flatMap(handlersOf)

const joinPath = (...parts: string[]) =>
  '/' +
  parts
    .flatMap((p) => p.split('/'))
    .filter((p) => p !== '')
    .join('/')

/** `{ method: 'GET', path: '/api/x/:id' }` for every path the handler is mounted on. */
export function httpRoutesOf(
  h: Pick<Handler, 'ctor' | 'handler'>,
  prefix = 'api',
): { method: string; path: string }[] {
  const base = Reflect.getMetadata(PATH_METADATA, h.ctor) as string | string[] | undefined
  const sub = Reflect.getMetadata(PATH_METADATA, h.handler) as string | string[]
  const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, h.handler) as RequestMethod]
  return [base ?? '']
    .flat()
    .flatMap((b) => [sub].flat().map((s) => ({ method, path: joinPath(prefix, b, s) })))
}

const reflector = new Reflector()

/** `RolesGuard`'s own read: `Reflector.getAllAndOverride`, the handler's value over the class's. */
export const metadataOf = <T>(key: string, h: Pick<Handler, 'ctor' | 'handler'>): T | undefined =>
  reflector.getAllAndOverride<T | undefined>(key, [h.handler, h.ctor])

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
 * `@Roles` shows up both as a diff here and as a real non-403.
 */
export const ROLES_PIN_FILE = join(__dirname, 'endpoint-roles.pin.json')

/** Rewrites the pin from the code; run from the repo root, then commit the diff for review. */
export const ROLES_PIN_UPDATE_COMMAND =
  'UPDATE_ENDPOINT_ROLES_PIN=1 pnpm --filter @crm/api exec vitest run src/endpoint-access.decisions.unit.spec.ts'

export const readRolesPin = (): Record<string, string> =>
  JSON.parse(readFileSync(ROLES_PIN_FILE, 'utf8')) as Record<string, string>

export function writeRolesPin(lists: Record<string, string>): void {
  const ci = process.env['CI']
  // A rewrite in CI would accept any role change without a reviewed diff.
  if (ci && ci !== 'false' && ci !== '0')
    throw new Error(
      `UPDATE_ENDPOINT_ROLES_PIN is refused when CI is set: run \`${ROLES_PIN_UPDATE_COMMAND}\` ` +
        'locally and commit the pin diff for review.',
    )
  writeFileSync(ROLES_PIN_FILE, JSON.stringify(lists, null, 2) + '\n')
}
