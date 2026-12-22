/** What the HTML provider is built from and what each of its stages reports. */

import type { ModelInputPolicy } from '../../structuring/ai-input-gate'
import { type HtmlStructurer } from '../../structuring/html-structurer.port'
import {
  type CollectionBatch,
  type CollectionErrorCode,
  type SourceCoverageScope,
} from '../reporting-provider'
import {
  type EnrichmentStatePort,
  type HostGatePort,
  type HtmlDetailFields,
  type HtmlDiscoveryStrategy,
  type RobotsPort,
} from './html-ports'

export interface HtmlLimits {
  /** Listing pages per attempt (the loop's `maxPages`). */
  maxPages: number
  /** Items one listing page may carry; more is drift (the loop's rule). */
  maxItemsPerPage: number
  maxListingBytes: number
  /** Detail fetches per attempt: the per-source quota. */
  maxDetails: number
  maxDetailBytes: number
  /** All response bytes of the attempt, listing and detail together. */
  maxTotalBytes: number
  /** A succeeded detail is due again after this long. */
  revisitAfterMs: number
  /** A failed detail is due again after this long. */
  retryAfterMs: number
}

export const DEFAULT_HTML_LIMITS: HtmlLimits = {
  maxPages: 5,
  maxItemsPerPage: 100,
  maxListingBytes: 2 * 1024 * 1024,
  maxDetails: 15,
  maxDetailBytes: 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  revisitAfterMs: 72 * 60 * 60 * 1000,
  retryAfterMs: 6 * 60 * 60 * 1000,
}

export type StageStatus = 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'POLICY_BLOCKED' | 'SKIPPED'

export interface HtmlDiscoveryReport {
  readonly method: 'HTML_LISTING'
  readonly status: StageStatus
  /** What the discovery covers: board, query, config version, window. */
  readonly scope: SourceCoverageScope
  readonly items: number
  /** Why discovery stopped short, or `null` when it read to the end. */
  readonly stop: CollectionErrorCode | null
  /** Every stop code the attempt recorded, counted. */
  readonly stops: Readonly<Partial<Record<CollectionErrorCode, number>>>
  readonly duplicatePages: number
  /** Posting links refused by `checkStoredLink` (the observation builder quarantines the item). */
  readonly rejectedLinks: number
  /** Items whose posting URL is off the approved hosts: kept as navigation, never detail-fetched. */
  readonly navigationOnly: number
  /** The robots reason when the whole source is policy-blocked. */
  readonly policyReason: string | null
}

export type DetailStop =
  | 'DETAIL_QUOTA'
  | 'BYTE_BUDGET'
  | 'COST_STOP'
  | 'DEADLINE'
  | 'CANCELLED'
  | 'METER_FAILED'
  | CollectionErrorCode

export interface HtmlDetailReport {
  readonly method: 'HTML_DETAIL'
  readonly status: StageStatus
  readonly fetched: number
  readonly unchanged: number
  readonly notDue: number
  readonly failed: number
  readonly policyDenied: number
  readonly navigationOnly: number
  readonly stop: DetailStop | null
  /** The items still due when the stage stopped early; the next attempt resumes from them. */
  readonly checkpoint: {
    readonly reason: DetailStop
    readonly remainingIds: readonly string[]
  } | null
}

export interface HtmlModelReport {
  readonly method: 'MODEL'
  readonly status: StageStatus
  /** The structurer's outcome kind (or `NOT_CONFIGURED` / `PORT_THREW`), never model text. */
  readonly reason: string | null
  readonly requested: number
  readonly applied: number
  /** Records naming an id discovery never produced: dropped. */
  readonly falseIdentity: number
  readonly remainingIds: readonly string[]
  /** Items whose third record-caused failure this was: not offered again until their content changes. */
  readonly parkedIds: readonly string[]
}

export type FieldMethod = 'DETAIL_HTML' | 'MODEL'

export interface HtmlEnrichment {
  readonly id: string
  readonly fields: HtmlDetailFields
  readonly methods: Readonly<Partial<Record<keyof HtmlDetailFields, FieldMethod>>>
  /** Model quotes for the fields the model filled. */
  readonly evidence: readonly { readonly field: string; readonly quote: string }[]
}

export interface HtmlCollectionResult {
  readonly batch: CollectionBatch
  readonly discovery: HtmlDiscoveryReport
  readonly detail: HtmlDetailReport
  readonly model: HtmlModelReport
  readonly enrichments: readonly HtmlEnrichment[]
  /** Every subrequest this provider sent (listing and detail), and their response bytes. */
  readonly usage: { readonly requests: number; readonly bytes: number }
}

export interface HtmlProviderDeps {
  readonly robots: RobotsPort
  readonly hostGate: HostGatePort
  readonly enrichment: EnrichmentStatePort
  readonly strategy: HtmlDiscoveryStrategy
  /** Optional: absent, Stage C is skipped and A/B complete on their own. */
  readonly model?: { readonly structurer: HtmlStructurer; readonly policy: ModelInputPolicy }
  readonly limits?: Partial<HtmlLimits>
}
