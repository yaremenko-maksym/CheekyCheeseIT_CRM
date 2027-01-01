/**
 * S3Service — unit tests.
 *
 * We mock the @aws-sdk/client-s3 client.send() so the tests stay offline.
 * The interesting bits are:
 *   - PutObjectCommand always carries CacheControl + SSE headers
 *   - getPresignedDownloadUrl default TTL is 24h (86400 s)
 *   - delete() swallows errors (idempotency for the hard-delete flow)
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { Env } from '../config/env'
import {
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3'
import { cacheControlForCategory, DEFAULT_PRESIGN_TTL_SEC, S3Service } from './s3.service'

const NAMED_KEY_ID = 'documents/SCAN/u-1/0e0b6c1a-1111-4222-8333-444455556666'
const NAMED_KEY = `${NAMED_KEY_ID}-Jane_Doe.pdf`

// Hoisted mocks
const sendSpy = vi.fn()
const getSignedUrlSpy = vi.fn()

vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
  const real = await importOriginal<typeof import('@aws-sdk/client-s3')>()
  return {
    ...real,
    S3Client: vi.fn(function () {
      return { send: sendSpy }
    }),
  }
})

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args: unknown[]) => getSignedUrlSpy(...args),
}))

function makeConfig(overrides: Record<string, unknown> = {}): ConfigService<Env, true> {
  const env: Record<string, unknown> = {
    S3_ENDPOINT: 'http://s3.local:9000',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'crm-documents',
    S3_FORCE_PATH_STYLE: true,
    S3_USE_SSE: true,
    AWS_ACCESS_KEY_ID: 'crmdevaccesskey',
    AWS_SECRET_ACCESS_KEY: 'crmdevsecretkey',
    ...overrides,
  }
  return {
    get: (key: string) => env[key],
  } as unknown as ConfigService<Env, true>
}

beforeEach(() => {
  sendSpy.mockReset()
  getSignedUrlSpy.mockReset()
})

describe('S3Service.upload', () => {
  it('sends PutObjectCommand with immutable Cache-Control (AVATAR) + SSE AES256', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue(undefined)

    await service.upload('documents/AVATAR/x/y.jpg', Buffer.from('abc'), 'image/jpeg', 'AVATAR')

    expect(sendSpy).toHaveBeenCalledTimes(1)
    const cmd = sendSpy.mock.calls[0]![0] as PutObjectCommand
    expect(cmd).toBeInstanceOf(PutObjectCommand)
    expect(cmd.input.Bucket).toBe('crm-documents')
    expect(cmd.input.Key).toBe('documents/AVATAR/x/y.jpg')
    expect(cmd.input.ContentType).toBe('image/jpeg')
    expect(cmd.input.CacheControl).toBe('public, max-age=31536000, immutable')
    expect(cmd.input.ServerSideEncryption).toBe('AES256')
  })

  it('omits SSE when S3_USE_SSE=false (dev/CI opt-out)', async () => {
    const service = new S3Service(makeConfig({ S3_USE_SSE: false }))
    sendSpy.mockResolvedValue(undefined)

    await service.upload('k', Buffer.from('abc'), 'image/jpeg', 'AVATAR')
    const cmd = sendSpy.mock.calls[0]![0] as PutObjectCommand
    expect(cmd.input.ServerSideEncryption).toBeUndefined()
  })

  it('omits SSE when S3_USE_SSE=false (Cloudflare R2 prod path — R2 rejects SSE-S3 header)', async () => {
    // Cloudflare R2 does not implement the SSE-S3 protocol. Sending
    // ServerSideEncryption: 'AES256' to R2 results in an API error.
    // R2 encrypts all data at rest by default, so omitting the header
    // is both required for R2 compatibility and safe from a security standpoint.
    const service = new S3Service(
      makeConfig({
        S3_USE_SSE: false,
        S3_ENDPOINT: 'https://abc123.r2.cloudflarestorage.com',
        S3_FORCE_PATH_STYLE: false,
      }),
    )
    sendSpy.mockResolvedValue(undefined)

    await service.upload(
      'documents/RESUME/x/y.pdf',
      Buffer.from('pdf'),
      'application/pdf',
      'RESUME',
    )

    const cmd = sendSpy.mock.calls[0]![0] as PutObjectCommand
    expect(cmd.input.ServerSideEncryption).toBeUndefined()
    // Cache-Control must still be set regardless of SSE mode — RESUME is a
    // sensitive category, so it gets the strict header, not the public one.
    expect(cmd.input.CacheControl).toBe('private, no-store')
  })

  it('sends SSE AES256 when S3_USE_SSE=true (AWS S3 prod path)', async () => {
    const service = new S3Service(makeConfig({ S3_USE_SSE: true }))
    sendSpy.mockResolvedValue(undefined)

    await service.upload(
      'documents/CONTRACT/x/y.pdf',
      Buffer.from('pdf'),
      'application/pdf',
      'CONTRACT',
    )

    const cmd = sendSpy.mock.calls[0]![0] as PutObjectCommand
    expect(cmd.input.ServerSideEncryption).toBe('AES256')
    expect(cmd.input.CacheControl).toBe('private, no-store')
  })
})

// ---------------------------------------------------------------------------
// task-file-storage-hardening §3 — Cache-Control is category-dependent:
// sensitive categories (CONTRACT/RECEIPT/INVOICE/RESUME/SCAN) must never ship
// the public/immutable header the bucket used to send for EVERY object,
// regardless of category — the presigned URL's short TTL was meaningless
// while the bytes themselves stayed cacheable in the browser (and any
// intermediate proxy) for a full year.
// ---------------------------------------------------------------------------

describe('cacheControlForCategory', () => {
  it.each(['CONTRACT', 'RECEIPT', 'INVOICE', 'RESUME', 'SCAN'] as const)(
    '%s → private, no-store',
    (category) => {
      expect(cacheControlForCategory(category)).toBe('private, no-store')
    },
  )

  it.each(['AVATAR', 'LOGO'] as const)('%s → public, immutable, 1 year', (category) => {
    expect(cacheControlForCategory(category)).toBe('public, max-age=31536000, immutable')
  })

  it('defaults to the strict (private, no-store) option for a missing category', () => {
    expect(cacheControlForCategory(null)).toBe('private, no-store')
    expect(cacheControlForCategory(undefined)).toBe('private, no-store')
  })
})

describe('S3Service.getPresignedDownloadUrl', () => {
  it('default TTL = 24h (86400 sec) and expiresAt aligns with now+TTL', async () => {
    const service = new S3Service(makeConfig())
    getSignedUrlSpy.mockResolvedValue('https://signed.example/key?sig=abc')

    const before = Date.now()
    const result = await service.getPresignedDownloadUrl('k')
    const after = Date.now()

    expect(result.url).toContain('signed.example')
    expect(getSignedUrlSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      expiresIn: DEFAULT_PRESIGN_TTL_SEC,
    })
    expect(DEFAULT_PRESIGN_TTL_SEC).toBe(24 * 60 * 60) // 86400 s

    const expiresMs = new Date(result.expiresAt).getTime()
    expect(expiresMs - before).toBeGreaterThanOrEqual(86_400_000 - 10)
    expect(expiresMs - after).toBeLessThanOrEqual(86_400_000 + 10)
  })

  it('caller can override TTL (used by tests / future short-lived flows)', async () => {
    const service = new S3Service(makeConfig())
    getSignedUrlSpy.mockResolvedValue('url')
    await service.getPresignedDownloadUrl('k', 300)
    expect(getSignedUrlSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      expiresIn: 300,
    })
  })

  it('downloadAs defaults to inline Content-Disposition (so receipt previews render in-browser instead of auto-downloading)', async () => {
    const service = new S3Service(makeConfig())
    getSignedUrlSpy.mockResolvedValue('url')

    // Simulate a cyrillic filename — the kind of thing variant 3 hybrid is for.
    await service.getPresignedDownloadUrl('k', undefined, 'Договор Иванов.pdf')

    const [, command] = getSignedUrlSpy.mock.calls[0]!
    const cd = (command as { input: { ResponseContentDisposition?: string } }).input
      .ResponseContentDisposition
    expect(cd).toBeDefined()
    // Default disposition is inline — fixes "PDF/receipt auto-downloads every
    // time SENIOR opens a transaction" regression.
    expect(cd).toContain('inline')
    expect(cd).not.toContain('attachment')
    // ASCII fallback: cyrillic stripped to underscores
    expect(cd).toContain('filename="')
    // RFC 5987 UTF-8 slot: percent-encoded original
    expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent('Договор Иванов.pdf')}`)
  })

  // task-file-storage-hardening §7 (minor): a raw `"` in a caller-controlled
  // filename used to reach the quoted `filename="..."` parameter unescaped —
  // this closes it centrally so every caller (not just ApplicationsService's
  // own ad hoc guard) is protected.
  it('strips quote/backslash/CR/LF from downloadAs before building either Content-Disposition slot', async () => {
    const service = new S3Service(makeConfig())
    getSignedUrlSpy.mockResolvedValue('url')

    const malicious = 'evil".pdf"; filename="pwned'
    await service.getPresignedDownloadUrl('k', undefined, malicious, 'attachment')

    const [, command] = getSignedUrlSpy.mock.calls[0]!
    const cd = (command as { input: { ResponseContentDisposition?: string } }).input
      .ResponseContentDisposition
    expect(cd).toBeDefined()
    // No unescaped quote survives inside either disposition slot — the
    // stripped filename can no longer break out of the quoted parameter.
    expect(cd).not.toContain('".pdf"; filename="pwned')
    expect(cd).toContain('filename="evil.pdf; filename=pwned"')
  })

  it('explicit disposition="attachment" still forces a Save dialog (for dedicated download endpoints)', async () => {
    const service = new S3Service(makeConfig())
    getSignedUrlSpy.mockResolvedValue('url')

    await service.getPresignedDownloadUrl('k', undefined, 'invoice.pdf', 'attachment')

    const [, command] = getSignedUrlSpy.mock.calls[0]!
    const cd = (command as { input: { ResponseContentDisposition?: string } }).input
      .ResponseContentDisposition
    expect(cd).toBeDefined()
    expect(cd).toContain('attachment')
    expect(cd).toContain('filename="invoice.pdf"')
  })

  it('omits Content-Disposition when downloadAs is not provided', async () => {
    const service = new S3Service(makeConfig())
    getSignedUrlSpy.mockResolvedValue('url')
    await service.getPresignedDownloadUrl('k')
    const [, command] = getSignedUrlSpy.mock.calls[0]!
    expect(
      (command as { input: { ResponseContentDisposition?: string } }).input
        .ResponseContentDisposition,
    ).toBeUndefined()
  })

  // task-file-storage-hardening MED-2 (security-review round 1): `upload()`'s
  // category-aware Cache-Control (§3) only ever applies to NEW writes —
  // every object already sitting in the bucket keeps its old header forever
  // since nothing re-writes stored object metadata. `ResponseCacheControl`
  // on the presigned GET closes that retroactively, no backfill needed.
  describe('ResponseCacheControl override (MED-2)', () => {
    it('overrides the response Cache-Control to private/no-store for a sensitive category', async () => {
      const service = new S3Service(makeConfig())
      getSignedUrlSpy.mockResolvedValue('url')

      await service.getPresignedDownloadUrl('k', undefined, undefined, 'inline', 'SCAN')

      const [, command] = getSignedUrlSpy.mock.calls[0]!
      const cc = (command as { input: { ResponseCacheControl?: string } }).input
        .ResponseCacheControl
      expect(cc).toBe('private, no-store')
    })

    it('overrides the response Cache-Control to public/immutable for AVATAR/LOGO', async () => {
      const service = new S3Service(makeConfig())
      getSignedUrlSpy.mockResolvedValue('url')

      await service.getPresignedDownloadUrl('k', undefined, undefined, 'inline', 'AVATAR')

      const [, command] = getSignedUrlSpy.mock.calls[0]!
      const cc = (command as { input: { ResponseCacheControl?: string } }).input
        .ResponseCacheControl
      expect(cc).toBe('public, max-age=31536000, immutable')
    })

    it('omits ResponseCacheControl when no category is passed (no override, unchanged legacy behaviour)', async () => {
      const service = new S3Service(makeConfig())
      getSignedUrlSpy.mockResolvedValue('url')

      await service.getPresignedDownloadUrl('k')

      const [, command] = getSignedUrlSpy.mock.calls[0]!
      expect(
        (command as { input: { ResponseCacheControl?: string } }).input.ResponseCacheControl,
      ).toBeUndefined()
    })
  })
})

describe('S3Service.delete', () => {
  it('sends DeleteObjectCommand for the key', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue(undefined)
    await service.delete('k')
    const cmd = sendSpy.mock.calls[0]![0] as DeleteObjectCommand
    expect(cmd).toBeInstanceOf(DeleteObjectCommand)
    expect(cmd.input.Key).toBe('k')
  })

  it('swallows errors (idempotency — re-running hard-delete must not throw)', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockRejectedValue(new Error('NoSuchKey'))
    await expect(service.delete('k')).resolves.toBeUndefined()
  })

  it('names a file it could not delete by its id, and asks storage for the full key', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    sendSpy.mockRejectedValue(new Error('R2 unreachable'))
    await new S3Service(makeConfig()).delete(NAMED_KEY)
    expect((sendSpy.mock.calls[0]![0] as DeleteObjectCommand).input.Key).toBe(NAMED_KEY)
    expect(warn.mock.calls).toEqual([
      [`S3 delete failed for key="${NAMED_KEY_ID}": R2 unreachable`],
    ])
    warn.mockRestore()
  })
})

describe('S3Service.getObject', () => {
  it('names an empty file by its id in the error, which its callers log', async () => {
    sendSpy.mockResolvedValue({})
    await expect(new S3Service(makeConfig()).getObject(NAMED_KEY)).rejects.toThrow(
      new Error(`S3 getObject returned empty body for key="${NAMED_KEY_ID}"`),
    )
    expect(sendSpy.mock.calls[0]![0].input.Key).toBe(NAMED_KEY)
  })
})

// ---------------------------------------------------------------------------
// F1 (task-fix-pr-390-round3 / MED-1): deleteOrThrow — additive, fail-loud
// sibling of delete(). Compensated pipelines (VacanciesRetentionCronService)
// need the reject signal delete() intentionally never gives them.
// ---------------------------------------------------------------------------

describe('S3Service.deleteOrThrow', () => {
  it('sends DeleteObjectCommand for the key', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue(undefined)
    await service.deleteOrThrow('k')
    const cmd = sendSpy.mock.calls[0]![0] as DeleteObjectCommand
    expect(cmd).toBeInstanceOf(DeleteObjectCommand)
    expect(cmd.input.Key).toBe('k')
  })

  it('resolves when the underlying send() succeeds (missing key is still a 204-style success)', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue(undefined)
    await expect(service.deleteOrThrow('missing-key')).resolves.toBeUndefined()
  })

  it('propagates transport errors — the opposite contract of delete() (MED-1 fix)', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockRejectedValue(new Error('R2 unreachable'))
    await expect(service.deleteOrThrow('k')).rejects.toThrow('R2 unreachable')
  })

  it('without a timeout, send() gets no abort signal (existing callers unchanged)', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue(undefined)
    await service.deleteOrThrow('k')
    expect(sendSpy.mock.calls[0]![1]).toBeUndefined()
  })

  it('with a timeout, a send() that never resolves is aborted and the call rejects', async () => {
    const service = new S3Service(makeConfig())
    // Never settles on its own: only the abort signal ends it, rejected the way
    // @smithy/node-http-handler's buildAbortError does (AbortError, the signal's reason as cause).
    sendSpy.mockImplementation(
      (_cmd: unknown, opts?: { abortSignal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts?.abortSignal?.addEventListener('abort', () => {
            const err = new Error('Request aborted', { cause: opts.abortSignal?.reason })
            err.name = 'AbortError'
            reject(err)
          })
        }),
    )
    const started = Date.now()
    await expect(service.deleteOrThrow('k', { timeoutMs: 30 })).rejects.toMatchObject({
      name: 'AbortError',
      cause: { name: 'TimeoutError' },
    })
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

// ---------------------------------------------------------------------------
// headLastModified: the resume orphan sweep re-checks an object's age right
// before deleting it (PR #1352, fix round 1).
// ---------------------------------------------------------------------------

describe('S3Service.headLastModified', () => {
  it('sends HeadObjectCommand for the bucket and key and returns LastModified', async () => {
    const service = new S3Service(makeConfig())
    const modified = new Date('2026-11-15T05:00:00.000Z')
    sendSpy.mockResolvedValue({ LastModified: modified })
    await expect(service.headLastModified('senior-resumes/u/a')).resolves.toBe(modified)
    const cmd = sendSpy.mock.calls[0]![0] as HeadObjectCommand
    expect(cmd).toBeInstanceOf(HeadObjectCommand)
    expect(cmd.input).toEqual({ Bucket: 'crm-documents', Key: 'senior-resumes/u/a' })
  })

  it('returns null when the object has no LastModified', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue({})
    await expect(service.headLastModified('k')).resolves.toBeNull()
  })

  it('returns null when the object is gone (NotFound or HTTP 404)', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockRejectedValueOnce(Object.assign(new Error('NotFound'), { name: 'NotFound' }))
    await expect(service.headLastModified('k')).resolves.toBeNull()
    sendSpy.mockRejectedValueOnce(
      Object.assign(new Error('Unknown'), { name: 'Unknown', $metadata: { httpStatusCode: 404 } }),
    )
    await expect(service.headLastModified('k')).resolves.toBeNull()
  })

  it('rethrows any other error (403, transport)', async () => {
    const service = new S3Service(makeConfig())
    const forbidden = Object.assign(new Error('Forbidden'), {
      name: 'Forbidden',
      $metadata: { httpStatusCode: 403 },
    })
    sendSpy.mockRejectedValueOnce(forbidden)
    await expect(service.headLastModified('k')).rejects.toBe(forbidden)
    sendSpy.mockRejectedValueOnce(new Error('R2 unreachable'))
    await expect(service.headLastModified('k')).rejects.toThrow('R2 unreachable')
  })
})

// ---------------------------------------------------------------------------
// MED-A security hardening: listObjects must be scoped to 'documents/' prefix
// ---------------------------------------------------------------------------

describe('S3Service.listObjects — Prefix-scoped listing (MED-A)', () => {
  it('always sends ListObjectsV2Command with Prefix="documents/" regardless of continuation token', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue({ Contents: [], NextContinuationToken: undefined })

    await service.listObjects()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    const cmd = sendSpy.mock.calls[0]![0] as ListObjectsV2Command
    expect(cmd).toBeInstanceOf(ListObjectsV2Command)
    expect(cmd.input.Prefix).toBe('documents/')
    expect(cmd.input.Bucket).toBe('crm-documents')
  })

  it('includes ContinuationToken when provided AND still scopes Prefix', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue({ Contents: [], NextContinuationToken: undefined })

    await service.listObjects('token-page-2')

    const cmd = sendSpy.mock.calls[0]![0] as ListObjectsV2Command
    expect(cmd.input.Prefix).toBe('documents/')
    expect(cmd.input.ContinuationToken).toBe('token-page-2')
  })

  it('maps returned Contents to { key, sizeBytes, lastModified } and omits items with no Key', async () => {
    const service = new S3Service(makeConfig())
    const now = new Date('2026-01-01T00:00:00Z')
    sendSpy.mockResolvedValue({
      Contents: [
        { Key: 'documents/RESUME/a.pdf', Size: 1024, LastModified: now },
        { Key: undefined, Size: 99 }, // must be filtered out
        { Key: 'documents/RECEIPT/b.jpg', Size: 2048, LastModified: now },
      ],
      NextContinuationToken: 'next-token',
    })

    const result = await service.listObjects()

    expect(result.objects).toHaveLength(2)
    expect(result.objects[0]).toEqual({
      key: 'documents/RESUME/a.pdf',
      sizeBytes: 1024,
      lastModified: now,
    })
    expect(result.objects[1]).toEqual({
      key: 'documents/RECEIPT/b.jpg',
      sizeBytes: 2048,
      lastModified: now,
    })
    expect(result.nextContinuationToken).toBe('next-token')
  })

  it('returns nextContinuationToken=undefined on the last page', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue({ Contents: [], NextContinuationToken: undefined })

    const result = await service.listObjects()
    expect(result.nextContinuationToken).toBeUndefined()
  })

  // task-file-storage-hardening §4: the reconciler needs to scan the
  // vacancy-applications/ prefix too (resumes were never covered by the
  // documents/-only default). The prefix is an explicit 3rd argument, not a
  // widened default, so every caller stays auditable.
  it('accepts an explicit prefix override (task-file-storage-hardening §4)', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue({ Contents: [], NextContinuationToken: undefined })

    await service.listObjects(undefined, 'vacancy-applications/')

    const cmd = sendSpy.mock.calls[0]![0] as ListObjectsV2Command
    expect(cmd.input.Prefix).toBe('vacancy-applications/')
  })

  it('combines an explicit prefix with a continuation token', async () => {
    const service = new S3Service(makeConfig())
    sendSpy.mockResolvedValue({ Contents: [], NextContinuationToken: undefined })

    await service.listObjects('token-page-2', 'vacancy-applications/')

    const cmd = sendSpy.mock.calls[0]![0] as ListObjectsV2Command
    expect(cmd.input.Prefix).toBe('vacancy-applications/')
    expect(cmd.input.ContinuationToken).toBe('token-page-2')
  })
})
