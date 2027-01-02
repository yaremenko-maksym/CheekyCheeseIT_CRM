import { vi } from 'vitest'

/**
 * Import first in a unit spec that reaches S3, image or PDF code only through its import graph:
 * loading the real packages costs CPU time the spec never uses. Not for a spec that runs such code:
 * a missing export throws, and production code that catches errors can hide that throw.
 */
vi.mock('@aws-sdk/client-s3', () => ({}))
vi.mock('@aws-sdk/s3-request-presigner', () => ({}))
vi.mock('sharp', () => ({}))
vi.mock('heic-convert', () => ({}))
// invoice-pdf.service.ts reads StandardFonts while it loads; its members are undefined, they do not throw
vi.mock('pdf-lib', () => ({ StandardFonts: {} }))
vi.mock('@pdf-lib/fontkit', () => ({}))
vi.mock('qrcode', () => ({}))
