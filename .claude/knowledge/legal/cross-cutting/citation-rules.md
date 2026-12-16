# Citation Rules

Every significant claim in a Legal agent's answer must have a source. This is a hard rule (see `.claude/agents/legal.md` → section «Hard rules»).

## What counts as a «significant claim»

- An assertion about a law norm («ФОП 3rd group limit 7M UAH»)
- An assertion about a deadline / procedure («a tax declaration is submitted by 1 May»)
- An assertion about a rate / amount / limit (any number)
- An assertion about a right / duty of the subject («GDPR requires consent»)
- An assertion about a government practice («ДПС usually treats X as Y»)

**Claims that do not require a separate citation:**

- General principles («contracts are better to have in writing»)
- Best practices without a specific regulatory base
- Logical conclusions from an already-cited source

## Citation formats

### 1. Law article (UA)

```
[Стаття 24 ПКУ](https://zakon.rada.gov.ua/laws/show/2755-17#n139)
```

- Hyperlink to zakon.rada.gov.ua
- Direct link to the article via the `#n<number>` anchor
- Use the commonly accepted abbreviation of the normative act: ПКУ (Податковий кодекс), ЦКУ (Цивільний кодекс), КЗпП (Кодекс законів про працю), Закон про віртуальні активи

### 2. GDPR and EU regulation

```
[GDPR Art.6(1)(b)](https://gdpr-info.eu/art-6-gdpr/)
[Regulation (EU) 2022/2554 (DORA)](https://eur-lex.europa.eu/eli/reg/2022/2554/oj)
```

- gdpr-info.eu — community-maintained, but an exact match of the official text
- eur-lex.europa.eu — official EU portal

### 3. Internal knowledge base

```
.claude/knowledge/legal/ua-fop/fop-3-group.md
.claude/knowledge/legal/gdpr/personal-data-categories.md
```

- Relative path from the repo root
- The specific file must be named (not «see .claude/knowledge/legal/»)

### 4. WebSearch result

```
WebSearch: https://tax.gov.ua/.../razyasnennya-123.html (collection date: 2026-05-31)
```

- Direct URL
- **The collection date is mandatory** — the law / clarification may change; the date tells the reader «verify recency»

### 5. Precedent / clarification of ДПС / letter

```
[Лист ДПС № 1234/6/12-34-15-25 від 15.03.2026](https://tax.gov.ua/...)
[Постанова ВС № 320/12345/22 від 10.04.2026](https://reyestr.court.gov.ua/...)
```

- Full document number
- Date
- Hyperlink to reyestr.court.gov.ua (for court decisions) or tax.gov.ua (for clarifications)

### 6. Reputable commentary (secondary)

```
Commentary: [Practice note Sayenko Kharenko](https://...) (collection date: 2026-05-31)
```

- The «Commentary:» prefix to distinguish from a primary source
- Used only for background or when no primary source exists
- Not sufficient for HIGH Confidence (max MED)

## Inline vs section citation

**Inline (preferably for short claims):**

> ФОП 3rd group has an income limit of 7M UAH ([Стаття 291.4 ПКУ](https://zakon.rada.gov.ua/laws/show/2755-17#n4877)) — exceeding it requires transition.

**In the «Sources» section (for aggregated claims):**

> ФОП 3rd group has an income limit of 7M UAH in 2026, exceeding it requires transition to the general system. The declaration is submitted quarterly.
>
> ### Sources
>
> - [Стаття 291.4 ПКУ](https://zakon.rada.gov.ua/laws/show/2755-17#n4877) — income limit
> - [Стаття 296 ПКУ](https://zakon.rada.gov.ua/...) — declaration procedure

Inline is easier for the reader (the source is next to the claim), but it lengthens prose. Mix is OK.

## What is NOT a valid source

- ❌ **AI-generated articles** (medium.com posts from a ChatGPT generator, Reddit threads with AI summaries)
- ❌ **Random forums without an identifiable expert author** (accountants' forums, without specifics)
- ❌ **Wikipedia as a primary source** (usable as background for general concepts, not for specific norms)
- ❌ **Outdated sites** (the last update before 2023 without checking that it is still current)
- ❌ **A translation of an article without a link to the original** (the translator may be wrong)
- ❌ **A quote from memory without verification** (hallucination risk)
- ❌ **«I think I read this somewhere»** — if you don't remember exactly → do not write

## If there is no source

This is a critical situation. Actions:

1. **WebSearch is mandatory.** Search in zakon.rada / GDPR portal / ДПС clarifications
2. **If WebSearch did not give a clear source:**
   - Explicitly mark «based on general principles, not specific statute»
   - Confidence: LOW
   - In the Disclaimer: «needs verification by a practicing lawyer, the specific norm was not found in open sources»
3. **Do not invent article numbers.** Better «I don't know with certainty» than a hallucinated citation.

## Stale citation check

When using an internal file `.claude/knowledge/legal/<topic>/<file>.md` — check the `Last verified` field in the file header:

- If `Last verified` is older than 6 months → lower Confidence (HIGH → MED) and mention «base .claude/knowledge/legal/... last verified YYYY-MM-DD, changes possible; re-check via WebSearch for critical action»
- If older than 12 months → MED → LOW, mandatory WebSearch

## Update policy

Citation rules are updated when:

- New source types appear (new official portals, formats)
- A miss is found in the existing practice (lesson recorded with tag `#citation`)

Update via PR.
