import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

/** Goes through the create steps to the last press, as far as the form lets. */
export async function submitCreate(user: UserEvent): Promise<void> {
  for (let press = 0; press < 2; press++) {
    const next = screen.queryByTestId('wizard-next-btn')
    if (next) await user.click(next)
  }
  const submit = screen.queryByTestId('user-dialog-submit')
  if (submit) await user.click(submit)
}

/** Saves the edit form and agrees to the money question when it comes. */
export async function saveEdit(user: UserEvent): Promise<void> {
  await user.click(screen.getByTestId('user-dialog-submit'))
  const agree = screen.queryByTestId('user-dialog-money-confirm-act')
  if (agree) await user.click(agree)
}
