/**
 * #1688, #1721 — the two one-time claim backfills, run against REAL Postgres.
 *
 * Runs the ACTUAL files of each: the read-only listing and the write file. Each test works on temp tables
 * of the real shape (`LIKE public.…`) that hide the real ones for its connection only, so the rows
 * of other specs are neither read nor written.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://…/<scratch db> pnpm --filter @crm/api test -- onchain-claim-backfill.integration
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Client, type QueryResult } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { namedTransferHash } from '../finance/onchain-tx'
import { hasDatabaseUrl } from '../test/require-real-db'

const read = (file: string) => readFileSync(path.resolve(__dirname, '../../drizzle', file), 'utf8')
const APPROVED = /(approved constant text := ')[0-9a-f]{64}'/

const BACKFILLS = [
  {
    log: 'onchain claim backfill',
    WRITE_SQL: read('manual/2026-12-27_onchain_claim_backfill.sql'),
    LISTING_SQL: read('manual-private/2026-12-27_onchain_claim_listing.sql'),
    hash: (byte: string) => `0x${byte.repeat(32)}`,
    link: (txHash: string) => `https://etherscan.io/tx/${txHash}`,
  },
  {
    log: 'tron claim backfill',
    WRITE_SQL: read('manual/2026-12-27_onchain_claim_backfill_tron.sql'),
    LISTING_SQL: read('manual-private/2026-12-27_onchain_claim_listing_tron.sql'),
    hash: (byte: string) => byte.repeat(32),
    link: (txHash: string) => `https://tronscan.org/#/transaction/${txHash}`,
  },
]

interface Row {
  type?: string
  status?: string
  txHash?: string | null
  url?: string | null
  deleted?: boolean
}

describe.each(BACKFILLS)('$log: the two files', ({ WRITE_SQL, LISTING_SQL }) => {
  it('find the rows with the same text', () => {
    const query = (sql: string) => {
      const text = sql.replace(/\s+/g, ' ')
      return text.slice(text.indexOf('WITH named AS'), text.indexOf('released_at IS NULL ) )'))
    }
    expect(query(WRITE_SQL)).toContain('dense_rank()')
    expect(query(WRITE_SQL)).toBe(query(LISTING_SQL))
  })
})

describe.skipIf(!hasDatabaseUrl()).each(BACKFILLS)('$log', (files) => {
  const { log, WRITE_SQL, LISTING_SQL, hash, link } = files
  const SKIPPED = `${log}: already applied, skipped`
  let client: Client
  let notices: string[]

  beforeEach(async () => {
    client = new Client({ connectionString: process.env.DATABASE_URL })
    notices = []
    client.on('notice', (n) => notices.push(n.message ?? ''))
    await client.connect()
    await client.query(`
      CREATE TEMP TABLE transactions (LIKE public.transactions INCLUDING DEFAULTS);
      CREATE TEMP TABLE consumed_tx_hashes (LIKE public.consumed_tx_hashes INCLUDING ALL);`)
  })

  afterEach(async () => {
    await client.end()
  })

  async function add(row: Row): Promise<string> {
    const id = randomUUID()
    await client.query(
      `INSERT INTO transactions
         (id, type, status, amount, tx_date, period_month, created_by, tx_hash, receipt_external_url, deleted_at)
       VALUES ($1, $2, $3, 100, '2026-06-05', '2026-06', $4, $5, $6, $7)`,
      [
        id,
        row.type ?? 'ADMIN_INCOME',
        row.status ?? 'PAID',
        randomUUID(),
        row.txHash ?? null,
        row.url ?? null,
        row.deleted ? new Date() : null,
      ],
    )
    return id
  }

  async function claim(
    txHash: string,
    purpose: string,
    over: { released?: boolean; submitter?: null; reference?: string } = {},
  ): Promise<string> {
    const reference = over.reference ?? randomUUID()
    await client.query(
      `INSERT INTO consumed_tx_hashes (tx_hash, purpose, reference_id, consumed_by_user_id, released_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        txHash,
        purpose,
        reference,
        over.submitter === null ? null : reference,
        over.released ? new Date() : null,
      ],
    )
    return reference
  }

  /** The rows of the read-only listing, as Master runs it. */
  async function selects(): Promise<QueryResult[]> {
    const results = (await client.query(LISTING_SQL)) as unknown as QueryResult[]
    return results.filter((r) => r.command === 'SELECT')
  }
  const listing = async () => (await selects())[0]!.rows
  const claimsOfTheBackfill = async () =>
    Number((await selects())[1]!.rows[0].claims_of_the_backfill)

  /** The write file, approved for the set the listing shows now unless another value is given. */
  async function backfill(approved?: string): Promise<void> {
    const value = approved ?? (await listing())[0]?.fingerprint ?? 'f'.repeat(64)
    const sql = WRITE_SQL.replace(APPROVED, `$1${value}'`)
    expect(sql).toContain(value)
    await client.query(sql)
  }

  const claims = async () =>
    (
      await client.query(
        `SELECT tx_hash, purpose, reference_id, consumed_by_user_id FROM consumed_tx_hashes
         WHERE consumed_by_user_id IS NULL ORDER BY tx_hash`,
      )
    ).rows

  it('claims an income with a recorded hash and a salary with the hash only in its link', async () => {
    const income = await add({ txHash: hash('aa') })
    const salary = await add({ type: 'SALARY', url: link(hash('BB').replace('0X', '0x')) })

    await backfill()

    expect(await claims()).toEqual([
      {
        tx_hash: hash('aa'),
        purpose: 'ADMIN_INCOME',
        reference_id: income,
        consumed_by_user_id: null,
      },
      { tx_hash: hash('bb'), purpose: 'SALARY', reference_id: salary, consumed_by_user_id: null },
    ])
    expect(notices).toEqual([`${log}: claims written`])
    expect(await claimsOfTheBackfill()).toBe(2)
    expect(await listing()).toEqual([])
  })

  it('leaves out two salaries that name one transfer, and claims the rest', async () => {
    await add({ type: 'SALARY', url: link(hash('cc')) })
    await add({ type: 'SALARY', url: link(hash('cc')) })
    const alone = await add({ type: 'SALARY', url: link(hash('dd')) })

    await backfill()

    expect((await claims()).map((c) => c.reference_id)).toEqual([alone])
  })

  it('writes nothing for rows that are deleted, not settled, of another type or already claimed', async () => {
    await add({ txHash: hash('01'), deleted: true })
    await add({ type: 'SALARY', status: 'PENDING', url: link(hash('02')) })
    await add({ type: 'SENIOR_INCOME', txHash: hash('03') })
    const claimed = await add({ txHash: hash('04') })
    await claim(hash('04'), 'ADMIN_INCOME', { reference: claimed })

    expect(await listing()).toEqual([])
    await backfill()

    expect(await claims()).toEqual([])
    expect(notices).toEqual([`${log}: nothing to claim`])
  })

  it('refuses any other set than the approved one and writes nothing', async () => {
    await add({ txHash: hash('aa') })
    const approved = (await listing())[0]!.fingerprint
    await add({ txHash: hash('bb') })

    await expect(backfill(approved)).rejects.toThrow('not the approved set')
    // The value in the file is the production one: it refuses here too.
    await expect(client.query(WRITE_SQL)).rejects.toThrow('not the approved set')
    expect(await claims()).toEqual([])
  })

  it('a second run changes nothing, with or without rows left out or added since', async () => {
    await add({ txHash: hash('aa') })
    await add({ type: 'SALARY', url: link(hash('cc')) })
    await add({ type: 'SALARY', url: link(hash('cc')) })
    const approved = (await listing())[0]!.fingerprint
    await backfill(approved)
    const before = await claims()

    await backfill(approved)
    await add({ txHash: hash('ee') })
    await backfill(approved)

    expect(await claims()).toEqual(before)
    expect(notices.slice(1)).toEqual([SKIPPED, SKIPPED])
  })

  it('does not write its claims again after an ADMIN released all of them', async () => {
    await add({ txHash: hash('aa') })
    const approved = (await listing())[0]!.fingerprint
    await backfill(approved)
    await client.query('UPDATE consumed_tx_hashes SET released_at = now()')

    await backfill(approved)

    expect(await claims()).toHaveLength(1)
    expect(notices.slice(1)).toEqual([SKIPPED])
  })

  it('refuses the whole approved set when one transfer was released before', async () => {
    await add({ txHash: hash('aa') })
    await add({ txHash: hash('bb') })
    await claim(hash('aa'), 'ADMIN_INCOME', { released: true })

    expect((await listing()).map((row) => row.released_before).sort()).toEqual([false, true])
    await expect(backfill()).rejects.toThrow('was released by an ADMIN')
    expect(await claims()).toEqual([])
  })

  it('does not take an unrelated claim without a submitter for its own', async () => {
    await claim(hash('01'), 'SALARY', { submitter: null })
    await add({ txHash: hash('aa') })

    expect(await claimsOfTheBackfill()).toBe(0)
    await expect(backfill('f'.repeat(64))).rejects.toThrow('not the approved set')
    await backfill()
    expect((await claims()).map((c) => c.tx_hash)).toEqual([hash('01'), hash('aa')])
  })

  it('lists a row whose transfer another record holds, and claims nothing for it', async () => {
    const income = await add({ txHash: hash('aa') })
    const payout = await claim(hash('aa'), 'PAYOUT')
    const free = await add({ txHash: hash('bb') })
    const fingerprint = (await listing())[0]!.fingerprint

    expect(await listing()).toEqual([
      expect.objectContaining({ id: free, held_by: null, held_by_id: null }),
      expect.objectContaining({ id: income, held_by: 'PAYOUT', held_by_id: payout }),
    ])
    await backfill(fingerprint)
    expect((await claims()).map((c) => c.reference_id)).toEqual([free])
  })

  it('reads a hash from a link by the rule of the API', async () => {
    const body = '9f'.repeat(32)
    const links = [
      `0x${body}`,
      `https://etherscan.io/tx/0X${body.toUpperCase()}`,
      `https://etherscan.io/tx/0x${body}?a=1`,
      `https://x.example/?u=https%3A%2F%2Fetherscan.io%2Ftx%2F0x${body}`,
      `https://x.example/0x${body}0`,
      `https://x.example/a0x${body}`,
      `https://x.example/0x${body.slice(2)}`,
      'https://drive.example/file',
      ` ${body.toUpperCase()} `,
      `https://tronscan.org/#/transaction/${body}`,
      `HTTPS://WWW.TRONSCAN.ORG/#/TRANSACTION/${body.toUpperCase()}?a=1`,
      `https://me@tronscan.org:443/?u=%2Ftransaction%2F${body}`,
      `https://tronscan.org/#/transaction/${body}0`,
      `https://tronscan.org/#/transaction/a${body}`,
      `https://nottronscan.org/#/transaction/${body}`,
      `https://evil.example\\@tronscan.org/#/transaction/${body}`,
      `https://tronscan.org:x@evil.example/#/transaction/${body}`,
      `https://x.example/${body}`,
    ]
    const other = '7e'.repeat(32)
    const rows: Pick<Row, 'txHash' | 'url'>[] = [
      ...links.map((url) => ({ url })),
      { txHash: `0x${body}`, url: `https://tronscan.org/#/transaction/${other}` },
      { txHash: '0xSIM-1', url: `https://tronscan.org/#/transaction/${body}` },
    ]
    // Each file claims the transfers of its own chains.
    const isTron = !hash('aa').startsWith('0x')
    const isMine = (named: string | null) => named?.startsWith('0x') === !isTron
    // The first file is approved as it is: it does not know that a bare hash names a Tron transfer,
    // so it reads the link of such a row.
    if (isTron) rows.push({ txHash: body, url: `0x${body}` })
    const expected = rows.map(({ txHash = null, url = null }) =>
      isMine(namedTransferHash({ txHash, receiptExternalUrl: url })),
    )
    const actual: boolean[] = []
    for (const row of rows) {
      const id = await add(row)
      actual.push((await listing()).some((found) => found.id === id))
      await client.query('DELETE FROM transactions WHERE id = $1', [id])
    }
    expect(actual).toEqual(expected)
    expect(new Set(expected)).toEqual(new Set([true, false]))
  })
})
