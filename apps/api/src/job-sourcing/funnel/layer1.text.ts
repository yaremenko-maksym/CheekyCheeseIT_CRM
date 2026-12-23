import { normalizeUnicode } from '@crm/shared'
import { NEGATORS, SOFTENER_STEMS } from './layer1.lexicon'
import type {
  Dimension,
  EvidenceSource,
  Layer1Evidence,
  Layer1Input,
  Verdict,
} from './layer1.types'
import { RULE_VERSION } from './layer1.types'

/** How Layer 1 reads text: phrases, negation, sentences, and which signal decides a dimension. */

const MAX_EXCERPT = 160
/** A negator counts when it is among this many words before the matched phrase, in the same clause. */
const NEGATION_WORDS = 5
const SOFTENER_WORDS = 4

// ---------------------------------------------------------------------------------------------
// Text, phrases, negation
// ---------------------------------------------------------------------------------------------

export interface Hit {
  index: number
  text: string
}

export const WORD_START = '(?<![\\p{L}\\p{N}])'
export const WORD_END = '(?![\\p{L}\\p{N}])'

/** One case-insensitive, whole-word regex per phrase list, compiled once. See `layer1.lexicon.ts`. */
export function phraseRegex(phrases: readonly string[]): RegExp {
  const alternatives = phrases.map((p) =>
    p.endsWith('*') ? `${p.slice(0, -1)}\\p{L}*` : `${p}${WORD_END}`,
  )
  return new RegExp(`${WORD_START}(?:${alternatives.join('|')})`, 'giu')
}

/** Lower-case, with `-` and `_` read as a space. Length-preserving, so indices stay valid. */
export const fold = (s: string): string => s.toLowerCase().replace(/[-–_]/g, ' ')

export function hitsOf(re: RegExp, folded: string): Hit[] {
  return [...folded.matchAll(re)].map((m) => ({ index: m.index ?? 0, text: m[0] }))
}

export const inside = (spans: readonly Hit[], index: number): boolean =>
  spans.some((s) => index >= s.index && index < s.index + s.text.length)

/** Anything that is not a letter or an apostrophe; callers drop the empty words it leaves. */
export const NON_WORD = /[^\p{L}']/u

export function precedingWords(folded: string, index: number, count: number): string[] {
  const head = folded.slice(0, index)
  const cut = Math.max(...['.', ';', '!', '?', ':', ','].map((c) => head.lastIndexOf(c)))
  // No punctuation: cut is -1, so this is the whole head.
  const clause = head.slice(cut + 1)
  return clause
    .split(NON_WORD)
    .filter((w) => w.length > 0)
    .slice(-count)
}

export const isNegator = (w: string): boolean =>
  (NEGATORS as readonly string[]).includes(w) || w.endsWith("n't")

export const isNegated = (folded: string, index: number, words = NEGATION_WORDS): boolean =>
  precedingWords(folded, index, words).some(isNegator)

export const isSoftened = (folded: string, index: number): boolean =>
  precedingWords(folded, index, SOFTENER_WORDS).some((w) =>
    SOFTENER_STEMS.some((stem) => w.startsWith(stem)),
  )

function normalizeText(text: string): string {
  return normalizeUnicode(text, 'NFKC')
    .replace(/\u0000/g, '')
    .replace(/’/g, "'")
}

/** Empty and whitespace-only pieces are harmless: no extractor reads a signal from them. */
const SENTENCE_BREAK = /[\r\n]|(?<=[.!?])\s/
const MARKDOWN_MARKS = /[*#>`]/g
export function sentencesOf(text: string): string[] {
  return normalizeText(text)
    .split(SENTENCE_BREAK)
    .map((s) => s.replace(MARKDOWN_MARKS, ' ').replace(/\s+/g, ' ').trim())
}

export const excerptOf = (s: string): string => s.slice(0, MAX_EXCERPT)

// ---------------------------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------------------------

export interface Signal<V> {
  value: V
  source: EvidenceSource
  field: string
  excerpt: string
  code: string
}

/** Precedence: structured hints and the title first, body requirement sections second. */
export const tierOf = (s: EvidenceSource): 0 | 1 => (s === 'BODY' ? 1 : 0)

export interface TextSource {
  source: EvidenceSource
  field: string
  text: string
}

export function textSources(input: Layer1Input): TextSource[] {
  const out: TextSource[] = [{ source: 'TITLE', field: 'title', text: input.title }]
  if (input.location) out.push({ source: 'STRUCTURED', field: 'location', text: input.location })
  if (input.employmentType)
    out.push({ source: 'STRUCTURED', field: 'employmentType', text: input.employmentType })
  if (input.seniorityHint)
    out.push({ source: 'STRUCTURED', field: 'seniorityHint', text: input.seniorityHint })
  for (const tag of input.tags ?? []) out.push({ source: 'STRUCTURED', field: 'tags', text: tag })
  out.push({ source: 'BODY', field: 'descriptionMd', text: input.descriptionMd })
  return out
}

/** Receives the folded sentence; returns the signals found in it. */
export type Extractor<V> = (folded: string) => Array<{ value: V; code: string }>

export function collect<V>(
  sources: TextSource[],
  extract: Extractor<V>,
  only: string[],
): Signal<V>[] {
  const out: Signal<V>[] = []
  for (const src of sources) {
    if (!only.includes(src.field)) continue
    for (const sentence of sentencesOf(src.text)) {
      for (const found of extract(fold(sentence))) {
        out.push({
          value: found.value,
          code: found.code,
          source: src.source,
          field: src.field,
          excerpt: excerptOf(sentence),
        })
      }
    }
  }
  return out
}

interface Resolution<V> {
  /** The agreed value, or null when there is nothing / a conflict. */
  value: V | null
  conflict: boolean
  evidence: Layer1Evidence[]
}

/**
 * Highest-precedence tier that has any signal decides. Distinct values inside that tier are a
 * conflict (unresolved, never guessed). Lower-tier signals stay on the record, marked unused.
 */
export function resolve<V>(signals: Signal<V>[]): Resolution<V> {
  const tier = signals.some((s) => tierOf(s.source) === 0) ? 0 : 1
  const deciding = signals.filter((s) => tierOf(s.source) === tier)
  const conflict = new Set(deciding.map((s) => s.value)).size > 1
  const evidence = signals.map<Layer1Evidence>((s) => ({
    source: s.source,
    field: s.field,
    excerpt: s.excerpt,
    code: s.code,
    used: tierOf(s.source) === tier && !conflict,
  }))
  return { value: conflict ? null : (deciding[0]?.value ?? null), conflict, evidence }
}

export const policyNote = (code: string, excerpt = ''): Layer1Evidence => ({
  source: 'POLICY',
  field: '',
  excerpt,
  code,
  used: true,
})

export function dim<V>(value: V, verdict: Verdict, evidence: Layer1Evidence[]): Dimension<V> {
  return { value, verdict, evidence, ruleVersion: RULE_VERSION }
}
