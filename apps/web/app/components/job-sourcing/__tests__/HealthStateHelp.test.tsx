import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { HealthStateHelp } from '../HealthStateHelp'

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('HealthStateHelp — backlog 345 (vi)', () => {
  it('SILENT exposes its threshold through a help button', async () => {
    render(
      <I18nTestProvider>
        <HealthStateHelp state="SILENT" />
      </I18nTestProvider>,
    )
    const button = screen.getByRole('button', { name: 'Що означає «Мовчить»' })
    await userEvent.click(button)
    expect(await screen.findByTestId('source-health-help-text')).toHaveTextContent(
      /вчетверо довше за звичайний проміжок/,
    )
  })

  it('a state without help text renders nothing', () => {
    render(
      <I18nTestProvider>
        <HealthStateHelp state="HEALTHY" />
      </I18nTestProvider>,
    )
    expect(screen.queryByTestId('source-health-help')).not.toBeInTheDocument()
  })
})
