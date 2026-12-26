/**
 * VacancyApplyForm — task-landing-redesign.md AC5 "форма (валид/невалид/
 * успех/ошибка)". `submitApplication` (network) and `useTurnstile` (loads a
 * real external script, see index.html) are mocked — the component's own
 * validation/state-machine logic is what's under test here, not the
 * network/widget itself (those are covered by manual verification + the
 * backend's own integration specs).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { VacancyApplyForm } from '@/components/marketing/vacancy-apply-form'
import { CONTACT_EMAIL } from '@/content/home'
import * as api from '@/lib/api'
import { getDictionary } from '@/i18n/dictionaries'

vi.mock('@/lib/use-turnstile', () => ({
  useTurnstile: () => ({
    containerRef: { current: null },
    token: 'test-turnstile-token',
    reset: vi.fn(),
  }),
}))

/**
 * TanStack Router's initial mount is async (Suspense-gated route
 * transition) — RTL's `render()` returns before the tree commits, so every
 * test must await something findBy* before the first synchronous
 * `getBy*`/click, or it sees an empty `<body><div /></body>`.
 */
async function renderForm(locale?: 'ru') {
  const rootRoute = createRootRoute({
    component: () => (
      <VacancyApplyForm
        slug="senior-ml-engineer"
        vacancyTitle="Senior ML Engineer"
        {...(locale ? { locale } : {})}
        dict={getDictionary(locale ?? 'en')}
      />
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  const result = render(<RouterProvider router={router} />)
  await screen.findByRole('heading', {
    name: locale === 'ru' ? 'Откликнуться на вакансию' : 'Apply for this role',
  })
  return result
}

function makePdfFile(name = 'resume.pdf') {
  return new File(['%PDF-1.4 fake'], name, { type: 'application/pdf' })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('VacancyApplyForm', () => {
  it('невалид — submit без данных показывает ошибки полей, НЕ вызывает submitApplication', async () => {
    const submitSpy = vi.spyOn(api, 'submitApplication')
    const user = userEvent.setup()
    await renderForm()

    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    expect(await screen.findByText('Please enter your name.')).toBeTruthy()
    expect(screen.getByText('Enter a valid email.')).toBeTruthy()
    expect(screen.getByText('Please attach your CV (PDF).')).toBeTruthy()
    expect(submitSpy).not.toHaveBeenCalled()
  })

  it('валид (happy path) — успешный submit переводит форму в success-состояние', async () => {
    vi.spyOn(api, 'submitApplication').mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    const fileInput = screen.getByLabelText(/CV/)
    await user.upload(fileInput, makePdfFile())

    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Application received')
    expect(screen.getByText(/Thanks, Ada/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Browse more roles' })).toBeTruthy()
  })

  it('ошибка сервера — submit провал показывает error-баннер, данные формы сохраняются', async () => {
    vi.spyOn(api, 'submitApplication').mockResolvedValue({
      ok: false,
      errorKind: 'rate-limited',
    })
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    const fileInput = screen.getByLabelText(/CV/)
    await user.upload(fileInput, makePdfFile())

    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent('Too many attempts in the last hour.')
    // Form data is preserved, NOT cleared, on error.
    expect(screen.getByLabelText(/Full name/)).toHaveValue('Ada Lovelace')
    expect(screen.getByLabelText(/Email/)).toHaveValue('ada@example.com')
  })

  it('locale="ru" — the server-error banner comes from the RU dictionary', async () => {
    vi.spyOn(api, 'submitApplication').mockResolvedValue({
      ok: false,
      errorKind: 'rate-limited',
    })
    const user = userEvent.setup()
    await renderForm('ru')

    await user.type(screen.getByLabelText(/Имя и фамилия/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    const fileInput = screen.getByLabelText(/CV/)
    await user.upload(fileInput, makePdfFile())

    await user.click(screen.getByRole('button', { name: 'Отправить отклик' }))

    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent('Слишком много попыток за последний час.')
  })

  it.each([
    ['validation', 'check your details'],
    ['too-large', '5 MB'],
    ['unsupported-media', 'valid PDF'],
    ['turnstile', 'not a robot'],
    ['closed', "This role isn't open anymore"],
    ['rate-limited', 'Too many attempts'],
    ['unavailable', 'an error on our side'],
    ['network', 'We could not reach the server'],
  ] as const)('names the cause of a failed submit: %s', async (errorKind, text) => {
    vi.spyOn(api, 'submitApplication').mockResolvedValue({ ok: false, errorKind })
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.upload(screen.getByLabelText(/CV/), makePdfFile())
    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    const banner = await screen.findByRole('alert')
    expect(banner.textContent?.replace(/[“”"]/g, '')).toContain(text)
    // Backlog 576: a failure the visitor cannot fix in the form offers the email address.
    const link = within(banner).queryByRole('link', { name: CONTACT_EMAIL })
    const offered = ['turnstile', 'rate-limited', 'unavailable', 'network'].includes(errorKind)
    expect(link?.getAttribute('href')).toBe(offered ? `mailto:${CONTACT_EMAIL}` : undefined)
  })

  it('a refused submit moves focus to the first wrong field, the CV input included (backlog 576)', async () => {
    const user = userEvent.setup()
    await renderForm()
    const submit = screen.getByRole('button', { name: 'Submit application' })

    await user.click(submit)
    expect(screen.getByLabelText(/Full name/)).toHaveFocus()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.click(submit)
    expect(screen.getByLabelText(/Email/)).toHaveFocus()

    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.click(submit)
    expect(screen.getByLabelText(/CV/)).toHaveFocus()
  })

  it('checks the values it sends: spaces around them are neither an error nor an answer (backlog 576)', async () => {
    const submitSpy = vi.spyOn(api, 'submitApplication').mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderForm()
    const submit = screen.getByRole('button', { name: 'Submit application' })

    await user.type(screen.getByLabelText(/Full name/), '   ')
    fireEvent.change(screen.getByLabelText(/Email/), { target: { value: ' ada@example.com ' } })
    await user.type(screen.getByLabelText('LinkedIn URL'), '   ')
    await user.upload(screen.getByLabelText(/CV/), makePdfFile())
    await user.click(submit)
    expect(screen.getByText('Please enter your name.')).toBeTruthy()
    expect(submitSpy).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.click(submit)
    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1))
    const sent = submitSpy.mock.calls[0]?.find((arg) => arg instanceof FormData) as FormData
    expect(sent.get('fullName')).toBe('Ada Lovelace')
    expect(sent.get('email')).toBe('ada@example.com')
    expect(sent.has('linkedinUrl')).toBe(false)
  })

  it('a cover letter over the limit is named at its field and is not sent', async () => {
    const submitSpy = vi.spyOn(api, 'submitApplication')
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.upload(screen.getByLabelText(/CV/), makePdfFile())
    const cover = screen.getByLabelText(/Cover letter/)
    fireEvent.change(cover, { target: { value: 'x'.repeat(2001) } })
    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    const error = await screen.findByText(getDictionary('en').vacancy.apply.errorCoverLetter)
    expect(cover).toHaveAttribute('aria-invalid', 'true')
    expect(cover).toHaveAttribute('aria-describedby', error.id)
    expect(submitSpy).not.toHaveBeenCalled()

    fireEvent.change(cover, { target: { value: 'short' } })
    expect(screen.queryByText(/at most 2000 characters/)).toBeNull()
  })

  it('validates the trimmed values: whitespace alone does not pass', async () => {
    const submitSpy = vi.spyOn(api, 'submitApplication')
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), '   ')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.upload(screen.getByLabelText(/CV/), makePdfFile())
    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    expect(await screen.findByText('Please enter your name.')).toBeTruthy()
    expect(submitSpy).not.toHaveBeenCalled()
  })

  it('sends the values it validated: optional fields trimmed, blank ones left out', async () => {
    const submitSpy = vi.spyOn(api, 'submitApplication').mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), ' Ada Lovelace ')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.type(screen.getByLabelText('LinkedIn URL'), ' https://linkedin.com/in/ada ')
    await user.type(screen.getByLabelText('GitHub URL'), '  ')
    await user.upload(screen.getByLabelText(/CV/), makePdfFile())
    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    await screen.findByRole('status')
    const sent = submitSpy.mock.calls[0]?.[1]
    expect(sent?.get('fullName')).toBe('Ada Lovelace')
    expect(sent?.get('linkedinUrl')).toBe('https://linkedin.com/in/ada')
    expect(sent?.has('githubUrl')).toBe(false)
    expect(sent?.has('telegram')).toBe(false)
  })

  it('невалидный LinkedIn URL — блокирует submit с понятной ошибкой', async () => {
    const submitSpy = vi.spyOn(api, 'submitApplication')
    const user = userEvent.setup()
    await renderForm()

    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.type(screen.getByLabelText('LinkedIn URL'), 'not-a-url')

    await user.click(screen.getByRole('button', { name: 'Submit application' }))

    expect(await screen.findByText(/Enter a valid LinkedIn URL/)).toBeTruthy()
    await waitFor(() => expect(submitSpy).not.toHaveBeenCalled())
  })

  it('task-landing-i18n.md — locale="ru" рендерит переведённые поля и ошибки валидации', async () => {
    const user = userEvent.setup()
    await renderForm('ru')

    expect(screen.getByText('Имя и фамилия')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Отправить отклик' }))
    expect(await screen.findByText('Пожалуйста, введите имя.')).toBeTruthy()
  })
})
