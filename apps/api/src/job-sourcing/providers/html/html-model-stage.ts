/** Stage C: the model fills what the deterministic stages left empty, and every owed item is settled. */

import type { AiInputSignal } from '../../structuring/ai-input-gate'
import {
  MODEL_FILLABLE_FIELDS,
  type DiscoveredRecord,
  type StructurerOutcome,
} from '../../structuring/html-structurer.port'
import { type CollectionContext } from '../reporting-provider'
import { type EnrichmentRecord, type HtmlDetailFields } from './html-ports'
import { parks, settledRecord, settlementsOf, type ModelSettlement } from './model-settlement'
import type { HtmlModelReport, HtmlEnrichment, HtmlProviderDeps } from './html-provider.types'

const strictestAiInput = (signals: readonly AiInputSignal[]): AiInputSignal =>
  signals.includes('no') ? 'no' : signals.includes('unspecified') ? 'unspecified' : 'yes'

/** A Stage B result that left a fillable field empty: what Stage C needs to fill it. */
export interface ModelCandidate {
  readonly url: string
  /** The detail page text, passed to the structurer and nowhere else. */
  readonly text: string
  readonly aiInput: AiInputSignal
  readonly enrichment: HtmlEnrichment
  /** The enrichment-state key and the record Stage B wrote, for settling `modelPending`. */
  readonly key: string
  readonly record: EnrichmentRecord
}

export const EMPTY_MODEL: Omit<HtmlModelReport, 'status' | 'reason'> = {
  method: 'MODEL',
  requested: 0,
  applied: 0,
  falseIdentity: 0,
  remainingIds: [],
  parkedIds: [],
}

export async function runModelStage(
  model: HtmlProviderDeps['model'],
  extractionVersion: string,
  enrichments: Map<string, HtmlEnrichment>,
  candidates: Map<string, ModelCandidate>,
  ctx: CollectionContext,
): Promise<{
  report: Omit<HtmlModelReport, 'parkedIds'>
  settlements: ReadonlyMap<string, ModelSettlement>
}> {
  const ids = [...candidates.keys()]
  if (model === undefined) {
    return {
      report: { ...EMPTY_MODEL, status: 'SKIPPED', reason: 'NOT_CONFIGURED' },
      settlements: new Map(),
    }
  }
  if (candidates.size === 0) {
    return {
      report: { ...EMPTY_MODEL, status: 'SKIPPED', reason: 'NOTHING_TO_FILL' },
      settlements: new Map(),
    }
  }
  const entries = [...candidates]
  const records: DiscoveredRecord[] = [
    ...entries.filter(([, c]) => c.record.modelOfferLast !== true),
    ...entries.filter(([, c]) => c.record.modelOfferLast === true),
  ].map(([id, c]) => ({
    id,
    url: c.url,
    text: c.text,
  }))
  let outcome: StructurerOutcome
  try {
    outcome = await model.structurer.structure({
      aiInput: strictestAiInput([...candidates.values()].map((c) => c.aiInput)),
      policy: model.policy,
      records,
      extractionVersion,
      signal: ctx.signal,
    })
  } catch {
    return {
      report: {
        ...EMPTY_MODEL,
        status: 'FAILED',
        reason: 'PORT_THREW',
        requested: records.length,
      },
      settlements: settlementsOf(null, ids),
    }
  }

  const remainingIds = 'remainingIds' in outcome ? outcome.remainingIds : []
  const settlements = settlementsOf(outcome, ids)
  if (outcome.kind !== 'EXTRACTED' && outcome.kind !== 'PARTIAL') {
    return {
      report: {
        ...EMPTY_MODEL,
        status: outcome.kind.startsWith('SKIPPED') ? 'SKIPPED' : 'FAILED',
        reason: outcome.kind,
        requested: records.length,
        remainingIds,
      },
      settlements,
    }
  }

  let applied = 0
  let falseIdentity = 0
  const done = new Set<string>()
  for (const record of outcome.records) {
    // FALSE IDENTITY: the model named a record discovery never sent it. Dropped, never fetched.
    const candidate = candidates.get(record.sourceId)
    if (candidate === undefined) {
      falseIdentity += 1
      continue
    }
    if (done.has(record.sourceId)) continue
    done.add(record.sourceId)
    const fields = { ...candidate.enrichment.fields }
    const methods = { ...candidate.enrichment.methods }
    const filled: string[] = []
    const fill = <K extends (typeof MODEL_FILLABLE_FIELDS)[number]>(
      field: K,
      value: HtmlDetailFields[K] | null,
    ) => {
      // Deterministic values win: the model only fills what Stage B left empty.
      if (fields[field] !== undefined || value === null) return
      fields[field] = value
      methods[field] = 'MODEL'
      filled.push(field)
    }
    fill('description', record.description)
    fill('location', record.location)
    fill('employmentType', record.employmentType)
    fill('remote', record.remote)
    if (filled.length === 0) continue
    applied += 1
    enrichments.set(record.sourceId, {
      id: record.sourceId,
      fields,
      methods,
      evidence: record.evidence.filter((e) => filled.includes(e.field)),
    })
  }
  return {
    report: {
      method: 'MODEL',
      status: outcome.kind === 'PARTIAL' ? 'PARTIAL' : 'COMPLETE',
      reason: outcome.kind === 'PARTIAL' ? outcome.stoppedBy.kind : null,
      requested: records.length,
      applied,
      falseIdentity,
      remainingIds,
    },
    settlements,
  }
}

/**
 * Settles every owed item after a model pass, per the outcome table (ADR 5.4; `model-settlement`).
 * Returns the items this pass parked, which the report must name.
 */
export async function settleModelPending(
  enrichment: HtmlProviderDeps['enrichment'],
  revisitAfterMs: number,
  candidates: Map<string, ModelCandidate>,
  settlements: ReadonlyMap<string, ModelSettlement>,
): Promise<string[]> {
  const parked: string[] = []
  for (const [id, { key, record }] of candidates) {
    const settlement = settlements.get(id)
    // No settlement only when no model is configured: those candidates were never made pending.
    if (settlement === undefined) continue
    try {
      await enrichment.put(key, settledRecord(record, settlement, revisitAfterMs))
      if (parks(record, settlement)) parked.push(id)
    } catch {
      // Left pending: the item is offered to the model again, which costs a pass, loses nothing.
    }
  }
  return parked
}
