import { Hourglass } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Step, StepNotice } from './step-parts'

/**
 * The personal contract is still a draft: the admin prepares it, the user waits. The wizard asks for
 * the status every 15 seconds and shows `SignContractStep` as soon as the contract is ready.
 */
export function ContractWaitScreen() {
  return (
    <Step title={<Trans>Підписання контракту</Trans>}>
      <StepNotice
        testId="contract-wait-screen"
        icon={Hourglass}
        title={<Trans>Контракт готується</Trans>}
        text={<Trans>Сторінка оновиться сама, щойно контракт буде готовий</Trans>}
      />
    </Step>
  )
}
