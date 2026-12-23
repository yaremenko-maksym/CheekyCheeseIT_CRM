import { fireEvent, render, screen } from '@testing-library/react'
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
  }) => (
    <button type="button" onClick={() => props.onSearchChange({ openDocId: 'd1' })}>
      {props.search.category}
    </button>
  ),
}))

import { Route } from '../../documents'

const Screen = (Route as unknown as { component: () => React.ReactNode }).component

beforeEach(() => {
  state.navigate.mockClear()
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
