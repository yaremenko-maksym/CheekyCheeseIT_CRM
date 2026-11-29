/**
 * manager-role plan PR 2: ProjectsTab has one role branch — JUNIOR sees a single "current
 * project" card. Every other role, MANAGER included, gets the active / archived lists.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const getMock = vi.fn()
vi.mock('@/lib/axios', () => ({ api: { get: (url: string) => getMock(url) } }))
vi.mock('@tanstack/react-router', () => ({ Link: () => null }))

import { ProjectsTab } from '../ProjectsTab'

function renderTab(role: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ProjectsTab userId="u-1" role={role} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  getMock.mockReset()
  getMock.mockResolvedValue({ data: [] })
  await loadCatalog('uk')
})

describe('ProjectsTab — role branch', () => {
  it('MANAGER gets the active list, asked by his own id, not the junior card', async () => {
    renderTab('MANAGER')
    expect(await screen.findByText('Активні (0)')).toBeInTheDocument()
    expect(screen.queryByText('Поточний проєкт')).not.toBeInTheDocument()
    expect(getMock).toHaveBeenCalledWith('/projects?userId=u-1')
  })

  it('JUNIOR gets the single current-project card', async () => {
    renderTab('JUNIOR')
    expect(await screen.findByText('Поточний проєкт')).toBeInTheDocument()
    expect(screen.queryByText('Активні (0)')).not.toBeInTheDocument()
  })
})
