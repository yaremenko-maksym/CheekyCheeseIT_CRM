type NormalizationForm = 'NFC' | 'NFD' | 'NFKC' | 'NFKD'
type Decomposed = 'NFD' | 'NFKD'
type ClassRanks = ReadonlyMap<string, number>

/**
 * Marks, and the two halfwidth sound marks: letters that become marks in NFKC and NFKD. Up to 30 in a
 * row are left to the engine: no real text has more (Unicode UAX #15, Stream-Safe Text Format). A
 * larger bound here is slow by itself: the match starts again at every mark of a run below it.
 */
const LONG_MARK_RUN = /[\p{M}\uFF9E\uFF9F]{31,}/gu

/** The engine moves `b` in front of `a`: the combining class of `b` is lower, and not 0. */
const swaps = (a: string, b: string): boolean => (a + b).normalize('NFD') !== a + b

const decompose = (characters: Iterable<string>, form: Decomposed): string[] =>
  [...characters].flatMap((ch) => [...ch.normalize(form)])

/**
 * A number per mark of `text`, in the order of the combining classes, read off the engine; none for
 * class 0, which never moves.
 */
function readClassRanks(text: string, form: Decomposed): ClassRanks {
  // U+0345 has the highest class and U+0334 the lowest: what swaps with neither has class 0
  const moving = [...new Set(decompose(new Set(text), form))]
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
function orderMarks(run: string, form: Decomposed, ranks: ClassRanks): string {
  let ordered = ''
  let byClass: string[] = []
  for (const mark of decompose(run, form)) {
    const at = ranks.get(mark)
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
 * whose size a stranger decides. One run of about 4,000,000 marks throws a RangeError; the largest
 * input has 200,000 characters.
 */
export const normalizeUnicode = (text: string, form: NormalizationForm): string =>
  unicodeNormalizer(text, form)(text)

/**
 * `normalizeUnicode` for many parts of one text: the order of its marks is read once. A part of
 * another text gets the right answer too, only without the gain in time on marks `text` does not have.
 */
export function unicodeNormalizer(text: string, form: NormalizationForm): (part: string) => string {
  const decomposed = form === 'NFC' || form === 'NFD' ? 'NFD' : 'NFKD'
  let ranks: ClassRanks | undefined
  return (part) =>
    // most parts are one letter: a run of 31 marks needs 31 characters, so do not look for one in less
    part.length < 31
      ? part.normalize(form)
      : part
          .replace(LONG_MARK_RUN, (run) =>
            orderMarks(run, decomposed, (ranks ??= readClassRanks(text, decomposed))),
          )
          .normalize(form)
}
