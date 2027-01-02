export * from './contracts/decision'
export * from './contracts/errors'
export * from './contracts/extraction'
export * from './contracts/config'
export {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  boundedRequest,
  readBounded,
  type FetchLike,
  type BoundedResult,
  type BoundedRequestOptions,
} from './http/bounded-request'
export * from './registry/model-registry'
export * from './registry/openrouter-catalog'
export * from './adapters/openrouter.extraction-adapter'
export * from './adapters/local.extraction-adapter'
export * from './adapters/jev.decision-adapter'
export * from './adapters/extraction-worker'
export * from './client'
export { stripUnstorableChars } from './internal/strip-unstorable'
export { MAX_EXTRACTION_INSTRUCTION_CHARS } from './internal/chat-completions'
export { isOpenRouterModerationRefusal } from './internal/classified-chat'
export { extractJsonObject, parseExtraction, runExtraction } from './internal/extraction-pipeline'
// The router (ADR 2026-11-03, 5.4c-2): only what the extraction worker's wiring needs. The router
// core with its signal, the leaf, the hosts and the memory adapter stay internal.
export {
  routerConfigSchema,
  routerCallCeilingMs,
  HOSTED_PROVIDERS,
  MAX_HOSTED_BUDGET_MS,
  type RouterConfig,
  type RouterConfigInput,
} from './router/config'
// The worker drops a Cloudflare route whose env account id would be refused (amendment 2026-11-17).
export { isCloudflareAccountId } from './router/cloudflare'
export { routerInputCeilingChars } from './router/fit'
export {
  ATTEMPT_CODES,
  createRouterExtractionAdapter,
  type RouterDeps,
  type RouterEvent,
  type AttemptCode,
  type SkipCode,
  type ExhaustedReason,
} from './router/router'
// The readiness answer the worker's /preflight sends (H.3): route state only, no model request.
export { ROUTER_READINESS, routerReadiness, type RouterReadiness } from './router/readiness'
export {
  createFileRouteStatePort,
  createOwnCapPort,
  type RouteStatePort,
  type OwnCapPort,
  type OwnCapUnit,
  type StateEvent,
  type FreeLimit,
} from './router/state'
export {
  createFileManagedModels,
  createManagedListWriter,
  type ManagedListWriter,
  type ManagedModels,
} from './router/managed-models'
// Self-heal jobs (5.4c-2b): the worker schedules them. Listing, probe and picks stay internal.
export {
  runDailyModelRefresh,
  runModelChainCheck,
  runProviderRefresh,
  runStartupModelRefresh,
  type ModelRefreshDeps,
  type ModelRefreshEvent,
  type ModelRefreshResult,
} from './router/model-refresh'
