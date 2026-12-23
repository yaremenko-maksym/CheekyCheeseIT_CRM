type NormalizationForm = 'NFC' | 'NFD' | 'NFKC' | 'NFKD'

/**
 * Marks, and the two halfwidth sound marks: letters that become marks in NFKC and NFKD. Up to 30 in a
 * row are left to the engine: no real text has more (Unicode UAX #15, Stream-Safe Text Format). A
 * larger bound here is slow by itself: the match starts again at every mark of a run below it.
 */
const LONG_MARK_RUN = /[\p{M}\uFF9E\uFF9F]{31,}/gu

/** The engine moves `b` in front of `a`: the combining class of `b` is lower, and not 0. */
const swaps = (a: string, b: string): boolean => (a + b).normalize('NFD') !== a + b

let classRanks: ReadonlyMap<string, number> | undefined

/** A number per mark, in the order of the combining classes; none for class 0, which never moves. */
function readClassRanks(): ReadonlyMap<string, number> {
  const marks = Array.from({ length: 0x110000 }, (_, code) => String.fromCodePoint(code))
    .filter((ch) => /\p{M}/u.test(ch))
    .flatMap((ch) => [...ch.normalize('NFKD')])
  // U+0345 has the highest class and U+0334 the lowest: a mark that swaps with neither has class 0
  const moving = [...new Set(marks)]
    .filter((mark) => swaps('\u0345', mark) || swaps(mark, '\u0334'))
    .sort((a, b) => Number(swaps(a, b)) - Number(swaps(b, a)))
  const ranks = new Map<string, number>()
  let classes = 0
  moving.forEach((mark, i) => {
    if (swaps(mark, moving[i - 1] ?? mark)) classes++
    ranks.set(mark, classes)
  })
  return ranks
}

/**
 * `run` decomposed, its marks in canonical order: by combining class, in the order written within a
 * class, between the marks of class 0.
 */
function orderMarks(run: string, form: 'NFD' | 'NFKD'): string {
  // read off the engine once, at the first long run
  classRanks ??= readClassRanks()
  let ordered = ''
  let byClass: string[] = []
  for (const mark of [...run].flatMap((ch) => [...ch.normalize(form)])) {
    const at = classRanks.get(mark)
    if (at === undefined) {
      ordered += byClass.join('') + mark
      byClass = []
    } else byClass[at] = (byClass[at] ?? '') + mark
  }
  return ordered + byClass.join('')
}

/**
 * `text.normalize(form)`, the same answer for every text, without its quadratic time on a long run
 * of combining marks (200,000 of them: over 20 s of a blocked event loop). The engine moves each mark
 * back over the marks before it; on a run already in canonical order nothing moves. Use it on text
 * whose size a stranger decides.
 */
export function normalizeUnicode(text: string, form: NormalizationForm): string {
  const decomposed = form === 'NFC' || form === 'NFD' ? 'NFD' : 'NFKD'
  return text.replace(LONG_MARK_RUN, (run) => orderMarks(run, decomposed)).normalize(form)
}
