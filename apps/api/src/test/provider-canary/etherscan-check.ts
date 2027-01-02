import type { ConfigService } from '@nestjs/config'
import {
  EtherscanService,
  type DepositVerification,
  type VerifierUnavailableReason,
} from '../../finance/etherscan.service'
import { failed, ok, type CheckResult, type FailureClass } from './canary-result'
import type { CanaryCheck, CanaryEnv } from './run-checks'

/**
 * A fixed, long-mined public USDT transfer, read from a public Ethereum node on 2026-12-23: a plain
 * `transfer()` to the USDT contract with one Transfer log, in block 18,000,000. Neither address
 * belongs to the company; the recipient is only compared, never printed.
 */
export const CANARY_TX = {
  hash: '0x73ee5f2594e154c73590ba8339e69a553b14ccce29b5a976b2725885cf86e185',
  recipient: '0x7e7bdf8b9bc6bdeeb936e694b3e721424c364e90',
  amountMinor: '337095759',
} as const

export const ETHERSCAN_SECRETS = ['ETHERSCAN_API_KEY'] as const

/** What production reads, and nothing else: the key and a production NODE_ENV. */
function configOf(values: Readonly<Record<string, string>>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService
}

const UNAVAILABLE_CLASS: Record<VerifierUnavailableReason, FailureClass> = {
  // The runner skips a check without its key, and the wallet is the constant above.
  NO_KEY: 'unexpected',
  NO_WALLET: 'unexpected',
  REJECTED: 'rejected',
  RATE_LIMITED: 'rate_limited',
  TIMEOUT: 'timeout',
  UNREACHABLE: 'unreachable',
  PROVIDER_ERROR: 'provider_error',
  MALFORMED: 'schema_mismatch',
}

/** The verification production runs on a deposit, judged field by field against the known tx. */
export function judgeDeposit(v: DepositVerification): CheckResult {
  if (v.failure === 'UNAVAILABLE') return failed(UNAVAILABLE_CLASS[v.unavailableReason])
  if (v.failure === 'NOT_FOUND' || !v.found) return failed('empty')
  if (v.failure !== undefined) return failed('schema_mismatch')
  const matches =
    v.toMatches &&
    v.confirmed &&
    v.onChainSuccess !== false &&
    v.amountUsdtMinor === CANARY_TX.amountMinor
  return matches ? ok(1) : failed('schema_mismatch')
}

export function etherscanCheck(): CanaryCheck {
  return {
    id: 'etherscan',
    secrets: ETHERSCAN_SECRETS,
    timeoutMs: 60_000,
    async run(env: CanaryEnv): Promise<CheckResult> {
      // NODE_ENV=production closes the keyless dev path: no key can never read as a verified tx.
      const service = new EtherscanService(
        configOf({ ETHERSCAN_API_KEY: env['ETHERSCAN_API_KEY'] ?? '', NODE_ENV: 'production' }),
      )
      return judgeDeposit(await service.verifyDeposit(CANARY_TX.hash, CANARY_TX.recipient))
    },
  }
}
