/**
 * NotificationsService — unit tests.
 *
 * Harness: drizzle stubs are kept small. We model the table as an in-memory
 * array and synthesize the chained query builder around it.
 *
 * Coverage:
 *  - create -> insert returns row with default-null readAt
 *  - listForUser respects userId scope (does not leak across users)
 *  - listForUser unreadOnly=true filters to unread
 *  - listForUser respects limit
 *  - unreadCount matches actual unread set
 *  - markRead is idempotent (no-op when already read)
 *  - markRead throws 403 for cross-user attempts
 *  - markRead throws 404 for missing notification
 *  - markAllRead flips every unread row for the user
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import type { ApprovalStatus } from '@crm/shared'
import {
  approvals,
  notificationEmails,
  notificationPreferences,
  projects,
} from '../database/schema'
import { makeTelemetryErrorsStub } from '../telemetry/__test-helpers__/telemetry-errors-stub'
import { NotificationsService } from './notifications.service'

interface NotifRow {
  id: string
  userId: string
  type: string
  title: string
  body: string | null
  link: string | null
  readAt: Date | null
  createdAt: Date
  // Позиция 6 — структурные идентификаторы. Три старых типа несут null во всех,
  // и именно так они и переносятся: без потери и без переписывания.
  subjectType: string | null
  subjectId: string | null
  secondaryId: string | null
  data: unknown
  dedupeKey: string | null
}

function makeHarness(seed: Partial<NotifRow>[] = []) {
  const rows: NotifRow[] = seed.map((s, i) => ({
    id: s.id ?? `n-${i}`,
    userId: s.userId ?? 'u-default',
    type: s.type ?? 'INVOICE_SIGN_REQUIRED',
    title: s.title ?? 'Test',
    body: s.body ?? null,
    link: s.link ?? null,
    readAt: s.readAt ?? null,
    createdAt: s.createdAt ?? new Date(2026, 4, 25 + i),
    subjectType: s.subjectType ?? null,
    subjectId: s.subjectId ?? null,
    secondaryId: s.secondaryId ?? null,
    data: s.data ?? null,
    dedupeKey: s.dedupeKey ?? null,
  }))

  /** Строки очереди писем (позиция 7a) — сюда уходит всё, что не уведомление. */
  const emailRows: Record<string, unknown>[] = []

  // Routing: callers signal which scope they want via these flags BEFORE
  // they call the service method under test. The stubs read them when the
  // service issues a query.
  const ctx = {
    scopeUserId: null as string | null,
    scopeUnreadOnly: false,
    markReadId: null as string | null,
    markAllForUserId: null as string | null,
    deleteId: null as string | null,
  }

  const db = {
    db: {
      query: {
        notifications: {
          // Used by markRead AND delete — we route by ctx.markReadId or
          // ctx.deleteId (callers set exactly one of these BEFORE invoking
          // the service method under test).
          findFirst: async (_args: { where: unknown }) => {
            const id = ctx.markReadId ?? ctx.deleteId
            ctx.markReadId = null
            if (!id) return undefined
            return rows.find((r) => r.id === id)
          },
        },
      },
      select: (_fields?: unknown) => {
        // Two select shapes:
        //   1. SELECT * — main list query (uses .where().orderBy().limit())
        //   2. SELECT count — uses .where() directly returning [{count}]
        const isCount = !!_fields
        if (isCount) {
          return {
            from: (_t: unknown) => ({
              where: async (_p: unknown) => {
                // Позиция 7a: тем же `select(fields).from(...).where(...)`
                // читаются настройки каналов. Пустой список = «человек ничего
                // не менял», то есть письма идут по умолчанию.
                if (_t === notificationPreferences) return []
                const uid = ctx.scopeUserId
                const unread = rows.filter((r) => (!uid || r.userId === uid) && r.readAt === null)
                return [{ count: unread.length }]
              },
            }),
          }
        }
        const listBuilder = {
          where: (_p: unknown) => listBuilder,
          orderBy: (_o: unknown) => listBuilder,
          limit: async (lim: number) => {
            const uid = ctx.scopeUserId
            return rows
              .filter(
                (r) => (!uid || r.userId === uid) && (!ctx.scopeUnreadOnly || r.readAt === null),
              )
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, lim)
          },
        }
        return {
          from: (_t: unknown) => listBuilder,
        }
      },
      // `create` теперь открывает свою транзакцию и делегирует в `createInTx`
      // (тот же приём, что `ApprovalsService.propose` / `proposeInTx`), поэтому
      // заглушка отдаёт тот же объект-базу — в памяти транзакция ничего не
      // меняет, а вызовы идут по тому же пути, что и в бою.
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(db.db),
      // Позиция 7a: сервис пишет уже в ДВЕ таблицы — уведомление и строку
      // очереди писем. Заглушка, складывающая обе в один массив, показала бы
      // зелёным даже запись письма вместо уведомления, поэтому маршрутизация
      // идёт по самой таблице. Содержимое очереди проверяется отдельно
      // (`notifications.email-enqueue.spec.ts`); здесь она только не мешает.
      insert: (_t: unknown) => ({
        values: (v: Record<string, unknown>) => {
          if (_t === notificationEmails) {
            const queued = () => {
              emailRows.push({ ...v })
              return [{ id: `e-${emailRows.length}`, ...v }]
            }
            return {
              returning: async () => queued(),
              onConflictDoNothing: (_target: unknown) => ({ returning: async () => queued() }),
            }
          }
          const insertRow = () => {
            const row: NotifRow = {
              id: `n-new-${rows.length}`,
              userId: v['userId'] as string,
              type: v['type'] as string,
              title: v['title'] as string,
              body: (v['body'] as string | null) ?? null,
              link: (v['link'] as string | null) ?? null,
              readAt: null,
              createdAt: new Date(),
              subjectType: (v['subjectType'] as string | null) ?? null,
              subjectId: (v['subjectId'] as string | null) ?? null,
              secondaryId: (v['secondaryId'] as string | null) ?? null,
              data: v['data'] ?? null,
              dedupeKey: (v['dedupeKey'] as string | null) ?? null,
            }
            rows.push(row)
            return [row]
          }
          return {
            returning: async () => insertRow(),
            // Частичный уникальный индекс (user_id, dedupe_key) — заглушка
            // повторяет ЕГО семантику, а не «любой конфликт»: строка без ключа
            // не сталкивается ни с чем.
            onConflictDoNothing: (_target: unknown) => ({
              returning: async () => {
                const key = (v['dedupeKey'] as string | null) ?? null
                if (
                  key !== null &&
                  rows.some((r) => r.userId === v['userId'] && r.dedupeKey === key)
                ) {
                  return []
                }
                return insertRow()
              },
            }),
          }
        },
      }),
      update: (_t: unknown) => ({
        set: (v: Record<string, unknown>) => ({
          where: async (_p: unknown) => {
            const newReadAt = (v['readAt'] as Date) ?? new Date()
            if (ctx.markAllForUserId) {
              for (const r of rows) {
                if (r.userId === ctx.markAllForUserId && r.readAt === null) {
                  r.readAt = newReadAt
                }
              }
              ctx.markAllForUserId = null
              return
            }
            // single-row markRead path: caller set markReadId BEFORE the
            // service emitted findFirst (which we already consumed). We
            // mirror the production path: find the row by the most recent
            // resolved candidate from findFirst (which we can't recover here)
            // — instead, we use a parallel hint set by the test.
            if (ctx.pendingMarkReadId) {
              const row = rows.find((r) => r.id === ctx.pendingMarkReadId)
              if (row) row.readAt = newReadAt
              ctx.pendingMarkReadId = null
            }
          },
        }),
      }),
      // `delete` removes rows whose id matches ctx.pendingDeleteId. The
      // service's `delete` flow calls findFirst (which we consumed above)
      // then issues this DELETE — tests set pendingDeleteId in parallel
      // with deleteId so the harness can wipe the right row.
      delete: (_t: unknown) => ({
        where: async (_p: unknown) => {
          if (ctx.pendingDeleteId) {
            const idx = rows.findIndex((r) => r.id === ctx.pendingDeleteId)
            if (idx >= 0) rows.splice(idx, 1)
            ctx.pendingDeleteId = null
          }
        },
      }),
    },
  } as unknown as ConstructorParameters<typeof NotificationsService>[0]

  // Augment ctx so tests can set pendingMarkReadId / pendingDeleteId in
  // parallel with markReadId / deleteId.
  type CtxAug = typeof ctx & {
    pendingMarkReadId: string | null
    pendingDeleteId: string | null
  }
  ;(ctx as CtxAug).pendingMarkReadId = null
  ;(ctx as CtxAug).pendingDeleteId = null
  // Заглушка телеметрии возвращается наружу: SR-H-1 сделал её единственным
  // наблюдаемым следом пропущенного уведомления, и тесты обязаны уметь этот
  // след прочитать.
  const telemetry = makeTelemetryErrorsStub()
  return { db, ctx: ctx as CtxAug, rows, telemetry }
}

/**
 * Журнал — второй наблюдаемый выход пропущенного уведомления (первый —
 * телеметрия). Сообщение в нём проверяется ПО СОДЕРЖАНИЮ: «отказ произошёл» и
 * «отказ понятен» — разные свойства, и пустая строка удовлетворяет только
 * первому. Возвращается список сообщений, а не сам шпион, чтобы утверждение
 * читалось про текст (тот же приём, что в `transaction-notifications.unit.spec.ts`).
 */
function spyOnLoggerErrors(svc: NotificationsService): string[] {
  const messages: string[] = []
  const logger = (svc as unknown as { logger: { error: (m: string) => void } }).logger
  vi.spyOn(logger, 'error').mockImplementation((m: string) => {
    messages.push(String(m))
  })
  return messages
}

describe('NotificationsService', () => {
  describe('create', () => {
    it('inserts a new row with default-null readAt', async () => {
      const { db } = makeHarness()
      const svc = new NotificationsService(db, makeTelemetryErrorsStub())
      const result = await svc.create({
        userId: 'u-1',
        type: 'INVOICE_SIGN_REQUIRED',
        title: 'Test',
        body: 'Hello',
        link: '/somewhere',
      })
      expect(result?.title).toBe('Test')
      expect(result?.readAt).toBeNull()
      expect(result?.type).toBe('INVOICE_SIGN_REQUIRED')
    })

    it('accepts null link (no-link notification)', async () => {
      const { db } = makeHarness()
      const svc = new NotificationsService(db, makeTelemetryErrorsStub())
      const result = await svc.create({
        userId: 'u-1',
        type: 'INVOICE_SIGN_REQUIRED',
        title: 'No link',
        link: null,
      })
      expect(result?.link).toBeNull()
    })

    it('accepts a valid relative link starting with /', async () => {
      const { db } = makeHarness()
      const svc = new NotificationsService(db, makeTelemetryErrorsStub())
      const result = await svc.create({
        userId: 'u-1',
        type: 'INVOICE_SIGNED',
        title: 'Signed',
        link: '/finance/invoices/abc',
      })
      expect(result?.link).toBe('/finance/invoices/abc')
    })

    // SR-H-1: опасная ссылка по-прежнему НЕ доезжает до базы — менялась не
    // строгость проверки, а цена отказа. Раньше здесь стоял `rejects.toThrow`,
    // то есть 400 вызывающему и откат его транзакции; теперь запись просто не
    // создаётся, а отказ виден в телеметрии.
    it.each([
      ['внешняя http-ссылка (open-redirect)', 'http://evil.com'],
      ['javascript: (XSS)', 'javascript:alert(1)'],
      ['ссылка без ведущего слеша', 'finance/invoices/123'],
    ])('%s: запись не создаётся, событие не падает', async (_name, link) => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const result = await svc.create({
        userId: 'u-1',
        type: 'INVOICE_SIGN_REQUIRED',
        title: 'Phish',
        link,
      })
      expect(result).toBeNull()
      expect(h.rows).toHaveLength(0)
      expect(h.telemetry.recordError).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'API',
          message: expect.stringContaining('Invalid notification link'),
        }),
      )
    })
  })

  describe('listForUser', () => {
    const seedAll = [
      { id: 'n1', userId: 'u-1', readAt: null, title: 'A', createdAt: new Date(2026, 4, 1) },
      { id: 'n2', userId: 'u-1', readAt: new Date(), title: 'B', createdAt: new Date(2026, 4, 2) },
      { id: 'n3', userId: 'u-1', readAt: null, title: 'C', createdAt: new Date(2026, 4, 3) },
      { id: 'n4', userId: 'u-2', readAt: null, title: 'X', createdAt: new Date(2026, 4, 4) },
    ]

    it('shows an old signature request without a stored object as gone after the trash', async () => {
      const tx = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
      const h = makeHarness([
        { id: 'old', userId: 'u-1', link: `/documents?category=INVOICE&openTx=${tx}` },
      ])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.scopeUserId = 'u-1'
      h.ctx.scopeUnreadOnly = false
      const resolveMany = vi.fn().mockResolvedValue(['missing'])
      Object.assign(svc, { subjectStates: { resolveMany } })

      const [item] = (await svc.listForUser('u-1', { unreadOnly: false, limit: 10 })).items

      const subject = { subjectType: 'TRANSACTION', subjectId: tx }
      expect(resolveMany).toHaveBeenCalledWith('u-1', [expect.objectContaining(subject)])
      expect(item).toMatchObject({ ...subject, subjectMissing: true })
    })

    it('scopes to userId — does not leak other users', async () => {
      const h = makeHarness(seedAll)
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.scopeUserId = 'u-1'
      h.ctx.scopeUnreadOnly = false
      const res = await svc.listForUser('u-1', { unreadOnly: false, limit: 10 })
      expect(res.items.length).toBe(3)
      expect(res.items.map((r) => r.title)).not.toContain('X')
    })

    it('unreadOnly=true filters to unread', async () => {
      const h = makeHarness(seedAll)
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.scopeUserId = 'u-1'
      h.ctx.scopeUnreadOnly = true
      const res = await svc.listForUser('u-1', { unreadOnly: true, limit: 10 })
      expect(res.items.length).toBe(2)
      expect(res.items.every((r) => r.readAt === null)).toBe(true)
    })

    it('respects limit', async () => {
      const h = makeHarness(seedAll)
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.scopeUserId = 'u-1'
      h.ctx.scopeUnreadOnly = false
      const res = await svc.listForUser('u-1', { unreadOnly: false, limit: 1 })
      expect(res.items.length).toBe(1)
    })

    it('unreadCount matches actual unread set for that user', async () => {
      const h = makeHarness(seedAll)
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.scopeUserId = 'u-1'
      const res = await svc.listForUser('u-1', { unreadOnly: false, limit: 10 })
      expect(res.unreadCount).toBe(2)
    })
  })

  /**
   * SR-L-8 (security-review круг 6, #664, defense-in-depth). Запрос к
   * `approvals` держит связь с получателем ТОЛЬКО через `approverUserId` в
   * `where` — без него пара «уведомление одного пользователя, строка
   * согласования другого» отличалась бы от «строки нет вовсе» только
   * дисциплиной производителей, а не структурой запроса. Строка чужого
   * подтверждающего обязана читаться КАК ОТСУТСТВУЮЩАЯ — `approvalSuperseded`,
   * тем же путём, что и полностью погашенная.
   *
   * Условия отбора раскрываются в настоящий SQL и ПРИМЕНЯЮТСЯ к строкам —
   * как их применила бы база, а не «заглушка отдаёт всё, что дали» (тот же
   * приём, что в `contract-notifications.unit.spec.ts` / `users.service.spec.ts`
   * — `PgDialect().sqlToQuery` вместо разбора внутренностей drizzle руками).
   */
  describe('resolveSubjectStates (private) — approvals scoped to the recipient (SR-L-8)', () => {
    // SR-M-18 (тот же круг, #664): `approvalIdFromData` теперь требует форму
    // uuid, поэтому тестовые идентификаторы обязаны быть настоящими uuid —
    // иначе `approvalIdFromData` вернул бы `null` ДО того, как запрос к
    // `approvals` вообще случится, и тест прошёл бы по неверной причине.
    const APPROVAL_UUID = '3fa85f64-5717-4562-b3fc-2c963f66afa6'

    const APPROVALS_COLUMNS: Record<string, string> = {
      id: 'id',
      superseded_at: 'supersededAt',
      approver_user_id: 'approverUserId',
    }
    const PROJECTS_COLUMNS: Record<string, string> = {
      id: 'id',
      archived_at: 'archivedAt',
    }

    function matchesWhere(
      condition: unknown,
      row: Record<string, unknown>,
      columns: Record<string, string>,
    ): boolean {
      const compiled = new PgDialect().sqlToQuery(
        condition as Parameters<PgDialect['sqlToQuery']>[0],
      )
      // A bare single-condition compile (e.g. a lone `inArray(...)`) is NOT
      // wrapped in parens and its own trailing `)` must survive; only an
      // `and(...)`-wrapped multi-condition compile starts with `(` — strip
      // that matching pair, and only that pair.
      const inner =
        compiled.sql.startsWith('(') && compiled.sql.endsWith(')')
          ? compiled.sql.slice(1, -1)
          : compiled.sql
      for (const part of inner.split(/\s+and\s+/i)) {
        const isNullMatch = /"[^"]+"\."([^"]+)"\s+is\s+null/i.exec(part)
        if (isNullMatch) {
          const field = columns[isNullMatch[1] as string]
          if (field === undefined) throw new Error(`заглушка не знает колонку: ${isNullMatch[1]}`)
          if (row[field] !== null) return false
          continue
        }
        const inMatch = /"[^"]+"\."([^"]+)"\s+in\s+\(([^)]+)\)/i.exec(part)
        if (inMatch) {
          const field = columns[inMatch[1] as string]
          if (field === undefined) throw new Error(`заглушка не знает колонку: ${inMatch[1]}`)
          const values = (inMatch[2] as string)
            .split(',')
            .map((p) => compiled.params[Number(p.trim().slice(1)) - 1])
          if (!values.includes(row[field])) return false
          continue
        }
        const eqMatch = /"[^"]+"\."([^"]+)"\s*=\s*\$(\d+)/.exec(part)
        if (eqMatch) {
          const field = columns[eqMatch[1] as string]
          if (field === undefined) throw new Error(`заглушка не знает колонку: ${eqMatch[1]}`)
          if (row[field] !== compiled.params[Number(eqMatch[2]) - 1]) return false
          continue
        }
        throw new Error(`заглушка не понимает условие: ${part}`)
      }
      return true
    }

    type ApprovalSeed = {
      id: string
      status: ApprovalStatus
      approverUserId: string
      supersededAt: Date | null
    }
    type ProjectSeed = { id: string; archivedAt: Date | null }

    function callResolveSubjectStates(
      recipientUserId: string,
      notifRows: {
        userId: string
        type: string
        subjectType: string | null
        subjectId: string | null
        data: unknown
      }[],
      approvalSeeds: ApprovalSeed[],
      projectSeeds: ProjectSeed[],
    ) {
      const db = {
        db: {
          select: (_fields?: unknown) => ({
            from: (t: unknown) => {
              if (t === approvals) {
                return {
                  where: async (cond: unknown) =>
                    approvalSeeds
                      .filter((r) =>
                        matchesWhere(
                          cond,
                          r as unknown as Record<string, unknown>,
                          APPROVALS_COLUMNS,
                        ),
                      )
                      .map((r) => ({ id: r.id, status: r.status })),
                }
              }
              if (t === projects) {
                return {
                  where: async (cond: unknown) =>
                    projectSeeds.filter((r) =>
                      matchesWhere(cond, r as unknown as Record<string, unknown>, PROJECTS_COLUMNS),
                    ),
                }
              }
              throw new Error('resolveSubjectStates harness: unexpected table in .from()')
            },
          }),
        },
      }
      const svc = new NotificationsService(
        db as unknown as ConstructorParameters<typeof NotificationsService>[0],
        makeTelemetryErrorsStub(),
      )
      const resolve = (
        svc as unknown as {
          resolveSubjectStates: (userId: string, rows: unknown[]) => Promise<unknown[]>
        }
      ).resolveSubjectStates.bind(svc)
      return resolve(recipientUserId, notifRows)
    }

    it('approval строки того же получателя — предложение активно', async () => {
      const [state] = await callResolveSubjectStates(
        'u-1',
        [
          {
            userId: 'u-1',
            type: 'SHARE_CONFIRM_REQUIRED',
            subjectType: 'PROJECT',
            subjectId: 'p-1',
            data: { approvalId: APPROVAL_UUID },
          },
        ],
        [{ id: APPROVAL_UUID, status: 'PENDING', approverUserId: 'u-1', supersededAt: null }],
        [{ id: 'p-1', archivedAt: null }],
      )
      expect(state).toBe('active')
    })

    it('approval строки ДРУГОГО подтверждающего — как отсутствующая, не оживляет уведомление', async () => {
      // Живая строка существует и не погашена — но принадлежит ЧУЖОМУ
      // подтверждающему. Без `eq(approverUserId, userId)` в `where` она нашлась
      // бы и дала 'active'; со связью — не находится вовсе, ровно как
      // погашенная (см. doc-комментарий `computeSubjectState`).
      const [state] = await callResolveSubjectStates(
        'u-1',
        [
          {
            userId: 'u-1',
            type: 'SHARE_CONFIRM_REQUIRED',
            subjectType: 'PROJECT',
            subjectId: 'p-1',
            data: { approvalId: APPROVAL_UUID },
          },
        ],
        [{ id: APPROVAL_UUID, status: 'PENDING', approverUserId: 'u-OTHER', supersededAt: null }],
        [{ id: 'p-1', archivedAt: null }],
      )
      expect(state).toBe('approvalSuperseded')
    })

    it('approval строка того же получателя, но уже решённая — «Решение уже принято»', async () => {
      const [state] = await callResolveSubjectStates(
        'u-1',
        [
          {
            userId: 'u-1',
            type: 'SHARE_CONFIRM_REQUIRED',
            subjectType: 'PROJECT',
            subjectId: 'p-1',
            data: { approvalId: APPROVAL_UUID },
          },
        ],
        [{ id: APPROVAL_UUID, status: 'APPROVED', approverUserId: 'u-1', supersededAt: null }],
        [{ id: 'p-1', archivedAt: null }],
      )
      expect(state).toBe('approvalDecided')
    })
  })

  describe('markRead', () => {
    it('marks a single notification as read', async () => {
      const h = makeHarness([{ id: 'n1', userId: 'u-1', readAt: null }])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.markReadId = 'n1'
      h.ctx.pendingMarkReadId = 'n1'
      await svc.markRead('u-1', 'n1')
      expect(h.rows[0]!.readAt).not.toBeNull()
    })

    it('is idempotent (already-read row is no-op)', async () => {
      const past = new Date('2026-05-01')
      const h = makeHarness([{ id: 'n1', userId: 'u-1', readAt: past }])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.markReadId = 'n1'
      h.ctx.pendingMarkReadId = 'n1'
      await svc.markRead('u-1', 'n1')
      expect(h.rows[0]!.readAt).toEqual(past)
    })

    it('throws 404 (not 403) when caller is not the owner — existence oracle (SEC-10)', async () => {
      const h = makeHarness([{ id: 'n1', userId: 'u-other', readAt: null }])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.markReadId = 'n1'
      await expect(svc.markRead('u-1', 'n1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'NOTIFICATION_NOT_FOUND', statusCode: 404 }),
      })
    })

    it('throws 404 when notification does not exist', async () => {
      const h = makeHarness([])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.markReadId = 'nope'
      await expect(svc.markRead('u-1', 'nope')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'NOTIFICATION_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('markAllRead', () => {
    it('flips every unread row for the user', async () => {
      const h = makeHarness([
        { id: 'n1', userId: 'u-1', readAt: null },
        { id: 'n2', userId: 'u-1', readAt: null },
        { id: 'n3', userId: 'u-1', readAt: new Date('2026-05-01') },
        { id: 'n4', userId: 'u-2', readAt: null },
      ])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.markAllForUserId = 'u-1'
      await svc.markAllRead('u-1')
      expect(h.rows[0]!.readAt).not.toBeNull()
      expect(h.rows[1]!.readAt).not.toBeNull()
      // n4 belongs to u-2 — untouched
      expect(h.rows[3]!.readAt).toBeNull()
    })
  })

  describe('delete', () => {
    it('removes the row when the caller owns it', async () => {
      const h = makeHarness([
        { id: 'n1', userId: 'u-1', readAt: null },
        { id: 'n2', userId: 'u-1', readAt: null },
      ])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.deleteId = 'n1'
      h.ctx.pendingDeleteId = 'n1'
      await svc.delete('u-1', 'n1')
      expect(h.rows.find((r) => r.id === 'n1')).toBeUndefined()
      // sibling row untouched
      expect(h.rows.find((r) => r.id === 'n2')).toBeDefined()
    })

    it('throws 404 (not 403) when the caller is not the owner — existence oracle (SEC-10)', async () => {
      const h = makeHarness([{ id: 'n1', userId: 'u-other', readAt: null }])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.deleteId = 'n1'
      await expect(svc.delete('u-1', 'n1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'NOTIFICATION_NOT_FOUND', statusCode: 404 }),
      })
      // Row still present after the failed call
      expect(h.rows.find((r) => r.id === 'n1')).toBeDefined()
    })

    it('throws 404 when the notification does not exist', async () => {
      const h = makeHarness([])
      const svc = new NotificationsService(h.db, h.telemetry)
      h.ctx.deleteId = 'nope'
      await expect(svc.delete('u-1', 'nope')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'NOTIFICATION_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  // ── Позиция 6 ────────────────────────────────────────────────────────────

  describe('структурные идентификаторы', () => {
    it('кладёт вид объекта, идентификаторы и данные — не готовый текст кнопки', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const created = await svc.create({
        userId: 'u-1',
        type: 'PROJECT_MEMBER_ADDED',
        title: 'Вас добавили в проект',
        subjectType: 'PROJECT',
        subjectId: 'p-1',
        data: { projectName: 'Acme' },
      })
      expect(created?.subjectType).toBe('PROJECT')
      expect(created?.subjectId).toBe('p-1')
      expect(created?.data).toEqual({ projectName: 'Acme' })
      expect(created?.subjectMissing).toBe(false)
    })

    it('данные, не подходящие форме своего типа, до базы не доезжают', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const result = await svc.create({
        userId: 'u-1',
        type: 'PROJECT_MEMBER_ADDED',
        title: 'Вас добавили в проект',
        subjectType: 'PROJECT',
        subjectId: 'p-1',
        data: { projectName: 42 },
      })
      expect(result).toBeNull()
      expect(h.rows).toHaveLength(0)
    })

    /**
     * SR-H-1 (security-review круг 1), вторая половина: производитель не имеет
     * права вето над событием. Раньше эта ветка бросала `BadRequestException`
     * внутри транзакции события — и легальное длинное значение (причина отказа,
     * имя проекта) откатывало сам отказ или само создание проекта.
     */
    describe('битые данные не отменяют событие, но отказ громкий', () => {
      it('вызывающий получает null вместо исключения — его транзакция жива', async () => {
        const h = makeHarness()
        const svc = new NotificationsService(h.db, h.telemetry)
        // `createInTx` — ровно тот путь, которым идут пять производителей
        // внутри транзакции своего события.
        const result = await svc.createInTx({} as never, {
          userId: 'u-1',
          type: 'PROJECT_MEMBER_ADDED',
          title: 'Вас добавили в проект',
          data: { projectName: 42 },
        })
        expect(result).toBeNull()
        expect(h.rows).toHaveLength(0)
      })

      it('пропуск уходит в телеметрию — тип и получатель названы, данные нет', async () => {
        const h = makeHarness()
        const svc = new NotificationsService(h.db, h.telemetry)
        await svc.create({
          userId: 'u-1',
          type: 'PROJECT_MEMBER_ADDED',
          title: 'Вас добавили в проект',
          subjectType: 'PROJECT',
          data: { projectName: 42 },
        })
        expect(h.telemetry.recordError).toHaveBeenCalledWith({
          source: 'API',
          message: expect.stringContaining('Invalid notification data for PROJECT_MEMBER_ADDED'),
          route: '/api/notifications',
          userId: 'u-1',
          meta: { type: 'PROJECT_MEMBER_ADDED', subjectType: 'PROJECT' },
        })
      })

      it('в журнале названы тип и получатель — иначе не найти сломавшегося производителя', async () => {
        const h = makeHarness()
        const svc = new NotificationsService(h.db, h.telemetry)
        const logged = spyOnLoggerErrors(svc)

        await svc.create({
          userId: 'u-1',
          type: 'PROJECT_MEMBER_ADDED',
          title: 'Вас добавили в проект',
          data: { projectName: 42 },
        })

        // Пропуск — это отказ, и он обязан быть читаемым: пустая строка в
        // журнале сообщает ровно столько же, сколько молчание.
        expect(logged).toHaveLength(1)
        expect(logged[0]).toContain('Notification skipped')
        expect(logged[0]).toContain('PROJECT_MEMBER_ADDED')
        expect(logged[0]).toContain('u-1')
      })

      it('отказ телеметрии тоже не роняет событие — и сам попадает в журнал', async () => {
        const h = makeHarness()
        vi.mocked(h.telemetry.recordError).mockRejectedValueOnce(new Error('telemetry down'))
        const svc = new NotificationsService(h.db, h.telemetry)
        const logged = spyOnLoggerErrors(svc)

        const result = await svc.create({
          userId: 'u-1',
          type: 'PROJECT_MEMBER_ADDED',
          title: 'Вас добавили в проект',
          data: { projectName: 42 },
        })

        expect(result).toBeNull()
        expect(h.rows).toHaveLength(0)
        // Две строки: сам пропуск и отказ канала, в который он не доехал.
        // Без второй «телеметрия молча не работает» выглядит как «ошибок нет».
        // SR-L-4 (круг 3): телеметрия больше не ждётся под транзакцией, её
        // отказ приходит отдельным микротаском — отсюда `waitFor`.
        await vi.waitFor(() => expect(logged).toHaveLength(2))
        expect(logged[1]).toContain('Telemetry did not accept the notification failure')
        expect(logged[1]).toContain('telemetry down')
      })

      it('причина отказа в пять тысяч символов уведомление пропускает, а не отменяет отказ', async () => {
        const h = makeHarness()
        const svc = new NotificationsService(h.db, h.telemetry)
        const result = await svc.createInTx({} as never, {
          userId: 'admin-1',
          type: 'APPROVAL_REJECTED',
          title: 'Предложение отклонено',
          // Производитель обязан усечь превью сам; если он этого не сделал —
          // страдает уведомление, а не решение синьора.
          data: {
            approverName: 'Иван',
            subjectKind: 'PROJECT',
            subjectTitle: 'Acme',
            reasonPreview: 'я'.repeat(5000),
          },
        })
        expect(result).toBeNull()
        expect(h.rows).toHaveLength(0)
        expect(h.telemetry.recordError).toHaveBeenCalledTimes(1)
      })

      it('имя проекта в 255 символов — легальная длина колонки — уведомление создаёт', async () => {
        const h = makeHarness()
        const svc = new NotificationsService(h.db, h.telemetry)
        const created = await svc.create({
          userId: 'u-1',
          type: 'PROJECT_MEMBER_ADDED',
          title: 'Вас добавили в проект',
          subjectType: 'PROJECT',
          subjectId: 'p-1',
          data: { projectName: 'я'.repeat(255) },
        })
        expect(created).not.toBeNull()
        expect(h.rows).toHaveLength(1)
        expect(h.telemetry.recordError).not.toHaveBeenCalled()
      })
    })

    it('данные типа вне реестра никакой формой не проверяются', async () => {
      // task-i18n-stage4-task6: `INVOICE_SIGN_REQUIRED` здесь раньше был
      // примером «старого типа» — реестр его теперь регистрирует
      // (`NEW_NOTIFICATION_TYPES`) и данные ЭТОГО типа проверяются формой,
      // так что для смысла теста («тип вне реестра — данные не проверяются
      // никак») нужен тип, которого реестр действительно не знает.
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const created = await svc.create({
        userId: 'u-1',
        type: 'SOME_TYPE_OUTSIDE_THE_REGISTRY' as never,
        title: 'Тип вне реестра',
        link: '/documents?category=INVOICE',
        data: { whatever: true },
      })
      expect(created?.subjectType).toBeNull()
      expect(created?.link).toBe('/documents?category=INVOICE')
    })
  })

  describe('идемпотентность', () => {
    it('второй раз с тем же ключом не создаёт вторую строку', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const input = {
        userId: 'u-1',
        type: 'TRANSACTION_ADDED' as const,
        title: 'Вам добавили транзакцию',
        subjectType: 'TRANSACTION' as const,
        subjectId: 't-1',
        data: { amount: '10.00', currency: 'USD', projectName: null },
        dedupeKey: 'TRANSACTION_ADDED:t-1',
      }
      expect(await svc.create(input)).not.toBeNull()
      expect(await svc.create(input)).toBeNull()
      expect(h.rows).toHaveLength(1)
    })

    it('тот же ключ ДРУГОМУ получателю — отдельная строка', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const input = {
        type: 'TRANSACTION_ADDED' as const,
        title: 'Вам добавили транзакцию',
        subjectType: 'TRANSACTION' as const,
        subjectId: 't-1',
        data: { amount: '10.00', currency: 'USD', projectName: null },
        dedupeKey: 'TRANSACTION_ADDED:t-1',
      }
      await svc.create({ ...input, userId: 'u-1' })
      await svc.create({ ...input, userId: 'u-2' })
      expect(h.rows).toHaveLength(2)
    })

    it('без ключа дубли разрешены — повторное предложение обязано спросить заново', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const input = {
        userId: 'u-1',
        type: 'SHARE_CONFIRM_REQUIRED' as const,
        title: 'Предложение по доле',
        subjectType: 'PROJECT' as const,
        subjectId: 'p-1',
        data: {
          scope: 'PROJECT' as const,
          projectName: 'Acme',
          previousPercent: 26,
          proposedPercent: 30,
          // QA-H-1 (круг 3): форма данных этого типа требует идентификатор
          // строки согласования — без него запись отвергается на границе.
          approvalId: '11111111-1111-4111-8111-111111111111',
        },
      }
      await svc.create(input)
      await svc.create(input)
      expect(h.rows).toHaveLength(2)
    })
  })

  describe('createManyInTx', () => {
    it('одна пачка получателей — по строке на каждого', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      await h.db.db.transaction(async (tx: unknown) =>
        svc.createManyInTx(tx as Parameters<typeof svc.createManyInTx>[0], [
          { userId: 'u-1', type: 'TEAM_NEW_MEMBER', title: 'В команде новый участник' },
          { userId: 'u-2', type: 'TEAM_NEW_MEMBER', title: 'В команде новый участник' },
        ]),
      )
      expect(h.rows.map((r) => r.userId)).toEqual(['u-1', 'u-2'])
    })
  })
  /**
   * SR-H-2 (security-review круг 2). `refuse()` круга 1 закрыл ТОЛЬКО разбор
   * данных: бросок на пути производителя до `createInTx` (или из самого
   * `tx.insert`) по-прежнему летел внутрь транзакции события и откатывал её —
   * на `fda3f11f` это роняло переход собеседования в HIRED вместе с созданием
   * проекта.
   *
   * `emitInTx` — шов, на котором это кончается: путь производителя целиком
   * выполняется во ВЛОЖЕННОЙ транзакции (в Postgres — `SAVEPOINT`), и ошибка
   * откатывает ровно её. Простого `try/catch` тут мало: ошибка Postgres
   * (невалидный jsonb — SR-M-3) абортит саму транзакцию, и перехват в JS её не
   * воскрешает — все последующие запросы события падали бы с «current
   * transaction is aborted».
   */
  describe('emitInTx — путь производителя во вложенной транзакции', () => {
    it('бросок производителя до вставки не долетает до вызывающего', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      spyOnLoggerErrors(svc)

      await expect(
        svc.emitInTx(h.db.db as never, async () => {
          throw new Error('резолв адресатов упал')
        }),
      ).resolves.toBeUndefined()
    })

    // The caller's `withDeadlockRetry` runs the event and the notification again.
    const emitFailing = async (code: string) => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)
      const failure = Object.assign(new Error('x'), { code })
      const produce = () => Promise.reject(failure)
      const reached = await svc.emitInTx(h.db.db as never, produce).then(
        () => null,
        (err: unknown) => err,
      )
      return { reached: reached === failure, logged: logged.length }
    }

    it.each(['40P01', '40001'])('%s reaches the caller', async (code) => {
      expect(await emitFailing(code)).toEqual({ reached: true, logged: 0 })
    })

    it('any other database error does not', async () => {
      expect(await emitFailing('23505')).toEqual({ reached: false, logged: 1 })
    })

    it('путь идёт во ВЛОЖЕННОЙ транзакции, а не в транзакции события', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const nested = vi.spyOn(h.db.db, 'transaction')

      await svc.emitInTx(h.db.db as never, async (sp) => {
        await svc.createInTx(sp, {
          userId: 'u-1',
          type: 'TEAM_MEMBER_ADDED',
          title: 'Вас добавили в команду',
          data: { teamName: 'Команда' },
        })
      })

      // Без вложенной транзакции откатывать было бы нечего, кроме транзакции
      // события — то есть ровно то вето, которое снимаем.
      expect(nested).toHaveBeenCalledTimes(1)
      expect(h.rows).toHaveLength(1)
    })

    it('в журнале и текст ошибки, и трасса — иначе не найти сломавшегося производителя', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)

      await svc.emitInTx(h.db.db as never, async () => {
        throw new Error('резолв адресатов упал')
      })

      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain('резолв адресатов упал')
      // Бросок может случиться ДО сборки payload — тогда стек единственный,
      // кто называет производителя.
      expect(logged[0]).toMatch(/\n\s+at /)
    })

    it('Error без трассы — в журнале остаётся хотя бы его текст', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)

      const bare = new Error('трассы нет')
      delete (bare as { stack?: string }).stack

      await svc.emitInTx(h.db.db as never, async () => {
        throw bare
      })

      expect(logged[0]).toContain('трассы нет')
    })

    it('брошенная не-Error причина тоже читается в журнале', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)

      await svc.emitInTx(h.db.db as never, async () => {
        throw 'строкой тоже бросают'
      })

      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain('строкой тоже бросают')
    })

    it.each([
      [
        'emitInTx',
        (svc: NotificationsService, h: ReturnType<typeof makeHarness>, err: Error) =>
          svc.emitInTx(h.db.db as never, async () => {
            throw err
          }),
      ],
      [
        'enqueueEmailInTx',
        (svc: NotificationsService, _h: ReturnType<typeof makeHarness>, err: Error) =>
          (
            svc as unknown as {
              enqueueEmailInTx: (...args: unknown[]) => Promise<void>
            }
          ).enqueueEmailInTx(
            {
              select: () => {
                throw err
              },
            },
            'n-1',
            'u-1',
            'INVOICE_SIGNED',
          ),
      ],
    ])('%s: a database error is logged without the values it was bound with', async (_n, run) => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)
      const driver = Object.assign(new Error('null value in column "title"'), {
        severity: 'ERROR',
        code: '23502',
      })
      const query = 'insert into "notifications" ("body") values ($1)'
      const err = Object.assign(new Error(`Failed query: ${query}\nparams: Jane Secret,4321.99`), {
        name: 'DrizzleQueryError',
        query,
        params: ['Jane Secret', '4321.99'],
        cause: driver,
      })

      await run(svc, h, err)

      const seen = JSON.stringify([logged, vi.mocked(h.telemetry.recordError).mock.calls])
      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain('23502')
      expect(seen).not.toContain('Jane Secret')
      expect(seen).not.toContain('4321.99')
    })

    it('пропуск уходит в телеметрию — короткой формой, без стека', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, h.telemetry)
      spyOnLoggerErrors(svc)

      await svc.emitInTx(h.db.db as never, async () => {
        throw new Error('резолв адресатов упал')
      })

      expect(h.telemetry.recordError).toHaveBeenCalledWith({
        source: 'API',
        message: 'Notification producer failed — Error: резолв адресатов упал',
        route: '/api/notifications',
      })
    })

    /**
     * SR-L-4 (security-review круг 2). Телеметрия пишет через тот же пул, а
     * захват ВТОРОЙ коннекции из-под открытой транзакции — классическая форма
     * pool-deadlock, стоит отказам пойти пачкой. Значит, ждать её под
     * транзакцией нельзя: неразрешённый промис телеметрии не имеет права
     * задержать событие.
     */
    it('не ждёт телеметрию под транзакцией — исчерпанный пул не держит событие', async () => {
      const h = makeHarness()
      vi.mocked(h.telemetry.recordError).mockReturnValue(new Promise<void>(() => {}))
      const svc = new NotificationsService(h.db, h.telemetry)
      spyOnLoggerErrors(svc)

      await expect(
        svc.emitInTx(h.db.db as never, async () => {
          throw new Error('boom')
        }),
      ).resolves.toBeUndefined()
      expect(h.telemetry.recordError).toHaveBeenCalledTimes(1)
    })

    it('отказ самой телеметрии не роняет событие', async () => {
      const h = makeHarness()
      vi.mocked(h.telemetry.recordError).mockRejectedValue(new Error('телеметрия недоступна'))
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)

      await expect(
        svc.emitInTx(h.db.db as never, async () => {
          throw new Error('boom')
        }),
      ).resolves.toBeUndefined()
      // Первая строка — сам отказ производителя, вторая — отказ канала
      // наблюдения; обе пишутся, ни одна не бросает.
      await vi.waitFor(() => expect(logged).toHaveLength(2))
      expect(logged[1]).toContain('телеметрия недоступна')
    })

    it('не-Error отказ телеметрии тоже читается в журнале', async () => {
      const h = makeHarness()
      vi.mocked(h.telemetry.recordError).mockRejectedValue('канал лёг строкой')
      const svc = new NotificationsService(h.db, h.telemetry)
      const logged = spyOnLoggerErrors(svc)

      await svc.emitInTx(h.db.db as never, async () => {
        throw new Error('boom')
      })

      await vi.waitFor(() => expect(logged).toHaveLength(2))
      expect(logged[1]).toContain('канал лёг строкой')
    })

    /**
     * SR-L-6 (security-review круг 3, #664). Тест выше («отказ самой
     * телеметрии не роняет событие») проверяет `recordError` ОТКЛОНЯЮЩИЙСЯ
     * асинхронно — это уже проходит через `.catch()` внутри `report()`. Этот
     * тест — про ДРУГОЕ: `report()` бросает СИНХРОННО, до того как успевает
     * что-либо зачейнить, потому что `this.telemetry` вообще недостижим (то
     * самое «собранный руками сервис без DI», на котором круг 2 поймал
     * SR-H-2). До правки этот бросок улетал бы из `catch`-блока `emitInTx`
     * наружу — то есть в транзакцию события.
     */
    it('SR-L-6: если сам обработчик отказа бросает синхронно (телеметрия недостижима), событие всё равно не страдает', async () => {
      const h = makeHarness()
      const svc = new NotificationsService(h.db, undefined as never)
      const logged = spyOnLoggerErrors(svc)

      await expect(
        svc.emitInTx(h.db.db as never, async () => {
          throw new Error('резолв адресатов упал')
        }),
      ).resolves.toBeUndefined()

      // Первая строка — сам отказ производителя (как и раньше); вторая —
      // отказ ЕГО ОБРАБОТЧИКА, доказывающая, что внутренний try/catch
      // реально сработал, а не то, что `report()` тихо не вызывался вовсе.
      expect(logged).toHaveLength(2)
      expect(logged[0]).toContain('резолв адресатов упал')
      expect(logged[1]).toContain('Notification failure handler itself failed')
    })
  })
})
