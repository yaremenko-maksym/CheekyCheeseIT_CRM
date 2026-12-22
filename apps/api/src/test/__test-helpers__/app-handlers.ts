import 'reflect-metadata'
import type { Type } from '@nestjs/common'
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants'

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
