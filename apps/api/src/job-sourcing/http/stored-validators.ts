import { z } from 'zod'

/**
 * Source fetch strategy U6b: the validators a host showed on its first request, kept in the run
 * `checkpoint` (key `validators`) so the next routine run can ask "has it changed?".
 *
 * The values come from the host and are sent back as request headers, so a value that is not
 * printable ASCII (a CR/LF would split a header) is refused here rather than at the socket. The
 * caps keep the serialised form well inside the checkpoint's 8192-character bound beside a cursor.
 */
const HEADER_VALUE = /^[\x20-\x7e]+$/

export const MAX_ETAG_CHARS = 512
export const MAX_LAST_MODIFIED_CHARS = 128

/**
 * Whether a host-supplied validator may be stored and sent back as a request header: a string,
 * not blank, printable ASCII only, and within its field's bound. The ONE rule for both validator
 * stores — the run checkpoint (the schema below) and the JSON binding's response cache — applied
 * on the store side AND the send side, so an oversized or header-splitting value a host returned
 * is neither kept nor replayed (backlog 296). Blank counts as absent: `If-None-Match: ` with no
 * value is a malformed precondition.
 */
export function isSendableValidator(
  value: string | null | undefined,
  field: 'etag' | 'lastModified',
): value is string {
  const max = field === 'etag' ? MAX_ETAG_CHARS : MAX_LAST_MODIFIED_CHARS
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= max &&
    HEADER_VALUE.test(value)
  )
}

// Hoisted out of the zod chain: inside the chain Stryker attaches the disable comment to the `.refine` member, not to the literal.
// Stryker disable next-line StringLiteral: isSendableValidator tests `field === 'etag'`, so any other field string gets the same Last-Modified bound.
const isSendableLastModified = (v: string): boolean => isSendableValidator(v, 'lastModified')

export const storedValidatorsSchema = z
  .object({
    /** The first request's URL: the validators are only valid for the resource they came from. */
    url: z.string().min(1).max(1024),
    etag: z
      .string()
      .refine((v) => isSendableValidator(v, 'etag'))
      .nullable(),
    lastModified: z.string().refine(isSendableLastModified).nullable(),
  })
  .refine((v) => v.etag !== null || v.lastModified !== null)

export type StoredValidators = z.infer<typeof storedValidatorsSchema>

/** A stored value that parses, or `null`: a damaged or absent value is "no validators", never a failure. */
export function parseStoredValidators(value: unknown): StoredValidators | null {
  const parsed = storedValidatorsSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** The validators a response showed, for `url`, or `null` when it showed none that can be stored. */
export function validatorsOf(
  url: string,
  shown: { etag: string | null; lastModified: string | null },
): StoredValidators | null {
  return parseStoredValidators({
    url,
    etag: blankToNull(shown.etag),
    lastModified: blankToNull(shown.lastModified),
  })
}

const blankToNull = (v: string | null): string | null => (v === null || v.trim() === '' ? null : v)

/** The request headers that ask "has it changed since?". Only the validator the host showed. */
export function conditionalHeadersOf(stored: StoredValidators): Record<string, string> {
  return {
    ...(stored.etag !== null && { 'if-none-match': stored.etag }),
    ...(stored.lastModified !== null && { 'if-modified-since': stored.lastModified }),
  }
}

/**
 * The JSON `finish` merges into the run's checkpoint, or `null` to leave the checkpoint alone.
 * Only a SUCCEEDED run that kept metrics writes: it replaces the stored validators with the ones
 * its first request showed, or drops them (`{}`) when that response showed none. A run that did
 * not succeed read a state it did not finish reading, so nothing it saw is trusted.
 */
export function validatorsPatchOf(
  outcome: string,
  metrics: { readonly nextValidators: StoredValidators | null } | undefined,
): string | null {
  if (outcome !== 'SUCCEEDED' || metrics === undefined) return null
  return JSON.stringify(
    metrics.nextValidators === null ? {} : { validators: metrics.nextValidators },
  )
}
