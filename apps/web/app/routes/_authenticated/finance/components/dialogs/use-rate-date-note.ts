import { useLingui } from '@lingui/react/macro'
import { fmtYyyymmdd, type ExchangeRates } from '../../constants'

/** The words shown when the rate behind the preview is not the one of the requested day (YYYYMMDD). */
export function useRateDateNote(rates: ExchangeRates | undefined, requestedDay: string) {
  const { t } = useLingui()
  if (!rates || rates.rateDate === requestedDay) return null
  if (rates.rateDate) {
    return t`На ${fmtYyyymmdd(requestedDay)} курс НБУ недоступний — застосовано курс за ${fmtYyyymmdd(rates.rateDate)}`
  }
  // No day at all: the server answered with today's or a built-in rate.
  if (rates.stale) {
    return t`На ${fmtYyyymmdd(requestedDay)} курс НБУ недоступний — застосовано приблизний курс`
  }
  return null
}
