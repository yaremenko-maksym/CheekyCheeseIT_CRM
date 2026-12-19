import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12
const KEY_BYTES = 32
const AUTH_TAG_BYTES = 16

export interface Aes256GcmCiphertext {
  iv: Buffer
  authTag: Buffer
  ciphertext: Buffer
}

type BinaryInput = string | Buffer

function toBuffer(value: BinaryInput): Buffer {
  return Buffer.from(value)
}

/**
 * Neutral AES-256-GCM primitive with HKDF-SHA-256 domain separation.
 * Serialization/versioning belongs to the caller; this class only derives a
 * purpose-specific key and encrypts/decrypts bytes, with optional GCM AAD.
 */
export class Aes256GcmHkdf {
  private readonly key: Buffer

  constructor(keyMaterial: BinaryInput, info: string) {
    if (info.length === 0) {
      throw new Error('HKDF info label is required')
    }

    this.key = Buffer.from(
      hkdfSync('sha256', toBuffer(keyMaterial), Buffer.alloc(0), Buffer.from(info), KEY_BYTES),
    )
  }

  encrypt(plaintext: BinaryInput, aad?: BinaryInput): Aes256GcmCiphertext {
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(ALGORITHM, this.key, iv)
    if (aad !== undefined) {
      cipher.setAAD(toBuffer(aad))
    }
    const ciphertext = Buffer.concat([cipher.update(toBuffer(plaintext)), cipher.final()])

    return {
      iv,
      authTag: cipher.getAuthTag(),
      ciphertext,
    }
  }

  decrypt(value: Aes256GcmCiphertext, aad?: BinaryInput): Buffer {
    // SR-865-L-4: a truncated tag weakens authentication; refuse it with the same
    // error a failed GCM check raises, so callers see one failure shape.
    if (value.authTag.length !== AUTH_TAG_BYTES) {
      throw new Error('Unsupported state or unable to authenticate data')
    }
    // Stryker disable next-line ObjectLiteral: equivalent, the length check above already refused every tag that is not 16 bytes; the option is kept so the decipher itself is pinned too
    const decipher = createDecipheriv(ALGORITHM, this.key, value.iv, {
      authTagLength: AUTH_TAG_BYTES,
    })
    if (aad !== undefined) {
      decipher.setAAD(toBuffer(aad))
    }
    decipher.setAuthTag(value.authTag)
    return Buffer.concat([decipher.update(value.ciphertext), decipher.final()])
  }
}
