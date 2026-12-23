import { Plural, Trans } from '@lingui/react/macro'

/** `names` is the API's list of the seniors a drop's team loses, joined with ", ". */
export function DetachedSeniors({ names }: { names: string }) {
  return (
    // No JSX space string inside <Trans>: Stryker mutates it, which changes the message id.
    // prettier-ignore
    <Trans>
      <Plural
        value={names.split(', ').length}
        _1="Активного сеньйора"
        one="Активних сеньйорів"
        few="Активних сеньйорів"
        many="Активних сеньйорів"
        other="Активних сеньйорів"
      /> буде від’єднано від команди без архівації: {names}.
    </Trans>
  )
}
