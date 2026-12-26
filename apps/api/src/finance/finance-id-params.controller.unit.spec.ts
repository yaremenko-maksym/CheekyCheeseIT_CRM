/**
 * Backlog 371 / 511: a path id of the finance routes that is not a UUID is a 400 of the pipe, not a
 * driver error on the `uuid` column. Every path id of the three controllers is read, so a new
 * route without the pipe fails here too.
 */
import { ParseUUIDPipe } from '@nestjs/common'
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants'
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum'
import { describe, expect, it } from 'vitest'
import * as balance from './balance.controller'
import * as settlements from './pending-settlement.controller'
import * as transactions from './transactions.controller'

type RouteArgs = Record<string, { data?: unknown; pipes?: unknown[] }>
type Controller = { name: string; prototype: object }

const controllers = [balance, settlements, transactions].flatMap(
  (module) =>
    Object.values(module).filter(
      (value) => typeof value === 'function' && value.name.endsWith('Controller'),
    ) as Controller[],
)

const pathIds = controllers.flatMap((controller) =>
  Object.getOwnPropertyNames(controller.prototype).flatMap((method) =>
    Object.entries(
      (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {}) as RouteArgs,
    )
      .filter(([key]) => key.startsWith(`${RouteParamtypes.PARAM}:`))
      .map(([, arg]) => [`${controller.name}.${method} :${String(arg.data)}`, arg] as const),
  ),
)

describe('path ids of the finance controllers', () => {
  it('reads the routes (a count of zero would pass every case below)', () => {
    expect(controllers.length).toBeGreaterThanOrEqual(3)
    expect(pathIds.length).toBeGreaterThanOrEqual(22)
  })

  it.each(pathIds)('%s goes through ParseUUIDPipe', (_name, arg) => {
    expect(arg.pipes).toContain(ParseUUIDPipe)
  })
})
