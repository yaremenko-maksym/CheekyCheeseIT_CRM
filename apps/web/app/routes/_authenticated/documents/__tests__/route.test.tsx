import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { DocumentsSearch } from '../types'
import { viewer } from './page-harness'

const state = vi.hoisted(() => ({ user: null as unknown, navigate: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    ...options,
    useSearch: () => ({ category: 'SCAN' }),
    useNavigate: () => state.navigate,
  }),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('@/hooks/use-role-guard', () => ({ useRoleGuard: () => {} }))
vi.mock('../DocumentsPage', () => ({
  DocumentsPage: (props: {
    search: DocumentsSearch
    onSearchChange: (patch: DocumentsSearch) => void
  }) => {
    const [draft, setDraft] = useState('')
    return (
      <>
        <button type="button" onClick={() => props.onSearchChange({ openDocId: 'd1' })}>
          {props.search.category}
        </button>
        <input aria-label="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
      </>
    )
  },
}))

import { Route } from '../../documents'

const { component: Screen, staticData } = Route as unknown as {
  component: () => React.ReactNode
  staticData: unknown
}

beforeEach(() => {
  state.navigate.mockClear()
})

it('takes the whole width of the shell', () => {
  expect(staticData).toEqual({ fullWidth: true })
})

it('draws nothing until the session is known', () => {
  state.user = null
  const { container } = render(<Screen />)
  expect(container).toBeEmptyDOMElement()
})

it('keeps the other search params and adds no history entry', () => {
  state.user = viewer('ADMIN')
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: 'SCAN' }))
  const [{ search, replace }] = state.navigate.mock.calls[0]!
  expect(search({ category: 'SCAN' })).toEqual({ category: 'SCAN', openDocId: 'd1' })
  expect(replace).toBe(true)
})

it('starts over for another account, and keeps its state for the same one', () => {
  state.user = viewer('ADMIN')
  const { rerender } = render(<Screen />)
  fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'left open' } })
  state.user = { ...viewer('ADMIN'), displayName: 'Нове Ім’я' }
  rerender(<Screen />)
  expect(screen.getByLabelText('draft')).toHaveValue('left open')
  state.user = { ...viewer('ADMIN'), id: 'someone-else' }
  rerender(<Screen />)
  expect(screen.getByLabelText('draft')).toHaveValue('')
})
