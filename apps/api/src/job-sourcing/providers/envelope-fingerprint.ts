import { createHash } from 'node:crypto'
import type { XmlElementNode } from '../xml/xml-port'

/**
 * The envelope fingerprint (source fetch strategy U2; ADR 2026-10-25 section 10): a sha256 of the
 * sorted, de-duplicated set of field NAMES a response's envelope carried, so a format change shows
 * before parsing fails. Values and order do not count. JSON hashes only the top-level keys
 * (`jsonEnvelopeFingerprint`); XML hashes the envelope's element and attribute names and does not
 * walk into records (`xmlEnvelopeFingerprint`). The sorted list is hashed as JSON, so a name that
 * contains a separator cannot collide with two names.
 */
function fingerprintOf(names: ReadonlySet<string>): string {
  return createHash('sha256')
    .update(JSON.stringify([...names].sort()))
    .digest('hex')
}

/**
 * The algorithm tags. A tagged fingerprint is the tag + the first (64 - tag length) hex of its
 * sha256, so it still matches the column CHECK `^[0-9a-f]{64}$`, and `detectFormatDrift` can tell
 * it from a legacy (every-depth) fingerprint or another tag and never compare across the change.
 * An untagged sha256 starts with a tag only by a 2^-32 chance.
 */
const JSON_TOP_LEVEL_TAG = 'feed0002'
const XML_ENVELOPE_TAG = 'feed0003'

/** Which algorithm made a stored fingerprint; values of different algorithms are not compared. */
export function fingerprintAlgorithm(
  fingerprint: string,
): 'json-top-level' | 'xml-envelope' | 'legacy' {
  if (fingerprint.startsWith(JSON_TOP_LEVEL_TAG)) return 'json-top-level'
  if (fingerprint.startsWith(XML_ENVELOPE_TAG)) return 'xml-envelope'
  return 'legacy'
}

/**
 * A parsed JSON value's ENVELOPE: its top-level object keys only. Nested values are not walked, so
 * items with optional keys and a short last page do not move it; item-level drift is the item
 * schema's job (`invalid / received`, `PARSE_DRIFT`). A root array hashes the fixed input `array`,
 * which no key list (always a JSON `[...]`) can produce, so object <-> array is still a change.
 */
export function jsonEnvelopeFingerprint(value: unknown): string {
  const input = Array.isArray(value)
    ? 'array'
    : JSON.stringify(typeof value === 'object' && value !== null ? Object.keys(value).sort() : [])
  const digest = createHash('sha256').update(input).digest('hex')
  return `${JSON_TOP_LEVEL_TAG}${digest.slice(0, 64 - JSON_TOP_LEVEL_TAG.length)}`
}

/**
 * A parsed XML document's ENVELOPE: the root's element and attribute names (`@`-prefixed) and the
 * names of the elements along it. The declared RECORD elements (`recordElements`: RSS `item`,
 * Personio `position`) add no name at all and are never walked into, whatever their count, so
 * 0, 1 and 3 records of one feed hash the same, and an optional tag inside a record does not move
 * the fingerprint (the same reason the JSON envelope takes only top-level keys). A renamed root,
 * or a renamed record (now an undeclared element, walked), still does.
 * Matched by local name, as `findChildren` matches. The caller declares every record element of
 * its document; an undeclared repeated record is walked like any other element.
 */
export function xmlEnvelopeFingerprint(
  root: XmlElementNode,
  recordElements: readonly string[],
): string {
  const names = new Set<string>()
  const walk = (element: XmlElementNode): void => {
    names.add(element.qualifiedName)
    for (const attribute of element.attributes) names.add(`@${attribute.qualifiedName}`)
    for (const child of element.children) {
      if (child.kind !== 'element' || recordElements.includes(child.localName)) continue
      walk(child)
    }
  }
  walk(root)
  const digest = fingerprintOf(names)
  return `${XML_ENVELOPE_TAG}${digest.slice(0, 64 - XML_ENVELOPE_TAG.length)}`
}
