/**
 * "Show password", on a profile and on a project, while its request is on the way: a browser drops
 * the focus of a `disabled` button to <body>, so the button only says it is busy.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/axios'
import { ProjectCredentialsSection } from '@/components/projects/ProjectCredentialsSection'
import { ProfileCredentialsSection } from '../ProfileCredentialsSection'

const ID = '00000000-0000-4000-8000-000000000001'
const credential = {
  id: ID,
  projectId: ID,
  userId: ID,
  label: 'Staging',
  login: 'admin',
  url: null,
  notes: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})

it.each([
  [403, 'Немає доступу до цього пароля. Зверніться до адміністратора.'],
  [429, 'Забагато запитів поспіль. Зачекайте трохи і спробуйте ще раз'],
  [500, 'Не вдалося отримати пароль. Спробуйте ще раз трохи пізніше.'],
])(
  'a password that did not come (%s) is announced, and the next press clears it',
  async (status, text) => {
    vi.mocked(api.get).mockImplementation((url) =>
      url.endsWith('/reveal')
        ? Promise.reject(Object.assign(new Error(), { isAxiosError: true, response: { status } }))
        : Promise.resolve({ data: [credential] }),
    )
    render(
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <ProfileCredentialsSection userId={ID} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    const button = await screen.findByTestId(`profile-credentials-reveal-btn-${ID}`)
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(new RegExp(`^${text}$`))

    vi.mocked(api.get).mockResolvedValue({ data: { password: 'S3cret' } })
    await userEvent.click(button)
    await screen.findByText('S3cret')
    expect(screen.queryByRole('alert')).toBeNull()
  },
)

describe.each([
  [
    'profile',
    `profile-credentials-reveal-btn-${ID}`,
    <ProfileCredentialsSection key="profile" userId={ID} />,
  ],
  [
    'project',
    `credentials-reveal-btn-${ID}`,
    <ProjectCredentialsSection key="project" projectId={ID} canEdit={false} />,
  ],
])('show password on a %s', (_name, testId, section) => {
  it('keeps the focus and sends one request while it waits', async () => {
    let answer = (_: { data: unknown }) => {}
    vi.mocked(api.get).mockImplementation((url) =>
      url.endsWith('/reveal')
        ? new Promise((resolve) => {
            answer = resolve
          })
        : Promise.resolve({ data: [credential] }),
    )
    render(
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>{section}</QueryClientProvider>
      </I18nTestProvider>,
    )
    const button = await screen.findByTestId(testId)
    await userEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(button).toBeEnabled()
    await userEvent.keyboard('{Enter}')
    const reveals = vi.mocked(api.get).mock.calls.filter(([url]) => url.endsWith('/reveal'))
    expect(reveals).toHaveLength(1)

    await act(async () => answer({ data: { password: 'S3cret' } }))
    await screen.findByText('S3cret')
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(button).toHaveFocus()
  })
})

it('profile: the busy button takes the second click of a double one itself', async () => {
  vi.mocked(api.get).mockImplementation((url) =>
    url.endsWith('/reveal') ? new Promise(() => {}) : Promise.resolve({ data: [credential] }),
  )
  render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <ProfileCredentialsSection userId={ID} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  const button = await screen.findByTestId(`profile-credentials-reveal-btn-${ID}`)
  await userEvent.dblClick(button)
  await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
  await userEvent.click(button)
  expect(button).toHaveClass('aria-disabled:cursor-not-allowed')
  expect(button).not.toHaveClass('aria-disabled:pointer-events-none')
  expect(button).toHaveFocus()
  const reveals = vi.mocked(api.get).mock.calls.filter(([url]) => url.endsWith('/reveal'))
  expect(reveals).toHaveLength(1)
})
