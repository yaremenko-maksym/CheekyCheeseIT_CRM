# Source fixtures

Every fixture here has a sibling `<name>.provenance.json` (shape: `phase3-common.md`, checked by
`fixture-provenance.spec.ts` and `quota-fixture-provenance.spec.ts`). Task 3.7 builds the manifest
from those files. **There are two kinds of fixture, and the provenance says which.**

## A capture

Bytes a server sent. `httpStatus` is the real status, `rawSha256` is the hash of the bytes as
received (it differs from `fileSha256`, because the committed file was trimmed by a parser), and
`trimmedBy` names the script.

## A unit example - NOT a capture

Written by hand from documentation, when no key is provisioned. It is for unit tests only and proves
nothing about a provider's real response. None is committed today. jooble, jsearch, theirstack and
reed hold the captures of the owner's controlled smoke of 2026-11-16, trimmed by
`trim-keyed-captures.mjs`; web3career, findwork and adzuna hold the captures of the controlled
authenticated smoke of 2026-11-29 from the production server, trimmed by
`trim-captures-2026-11-29.mjs` (Adzuna stays BLOCKED by its status constant, not by its fixture);
careerjet holds the capture of the controlled authenticated request of 2026-12-26 from the production
server, trimmed by `trim-careerjet-capture.mjs`.
Re-running the 2026-11-29 script (the three commands at its top) on the raw captures reproduces the
committed fixtures byte for byte. It also replaces the Web3.career referral ref and the Adzuna
`adref`; the Adzuna `utm_source=<ADZUNA_APP_ID>` placeholder was already in the capture as handed over.
The manifest specs build a sentinel in a temporary copy when they need one.
A manifest reader must treat all of these as the marker, in this order of strength:

1. `fetchedAt` and `termsCheckedAt` are **`1970-01-01T00:00:00.000Z`**: nothing was fetched and no
   terms were read. An epoch means "never", never a date. (The date the documentation was read is
   in `notes`.)
2. `httpStatus` is **`0`** and `rawSha256` is the SHA-256 of the empty string
   (`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`): no bytes were received.
3. `trimmedBy` starts **`none: written by hand from`**.
4. `permission` is `KEY_REQUIRED`, and `notes` starts **`SENTINEL:`** and contains
   **`UNIT EXAMPLE ONLY, NOT A CAPTURE`**.

An example is replaced, not edited, when the owner's controlled authenticated smoke produces a real
response: the replacement is a capture and carries a real status and hash.
