/** The server's PDF: an answer that nobody waits for any more changes nothing. */
import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const api = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api }))

import { PreviewDialog } from '../components/publish/PreviewDialog'

it('a request that was given up and fails later does not hide the PDF that has come', async () => {
  await loadCatalog('uk')
  URL.createObjectURL = vi.fn(() => 'blob:pdf')
  URL.revokeObjectURL = vi.fn()
  let fail = (_: Error) => {}
  api.post
    .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    .mockResolvedValueOnce({ data: new Blob(['%PDF-1.4']) })
  // Development mounts twice: the first request is given up at once.
  render(
    <StrictMode>
      <I18nTestProvider>
        <PreviewDialog
          open
          onClose={vi.fn()}
          title="Перегляд"
          text="Документ"
          request={{ path: '/x', payload: {}, filename: 'x.pdf' }}
        />
      </I18nTestProvider>
    </StrictMode>,
  )
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1))
  expect(api.post).toHaveBeenCalledTimes(2)
  await act(async () => fail(new Error('canceled')))
  expect(screen.queryByText(/^Не вдалося завантажити PDF/)).not.toBeInTheDocument()
  expect(screen.getByTitle(/x\.pdf/)).toHaveAttribute('src', expect.stringContaining('blob:pdf'))
  // On a screen lower than the PDF the box scrolls, so all of it can be reached.
  expect(screen.getByTestId('preview-dialog-document')).toHaveClass('min-h-0', 'overflow-y-auto')
})
