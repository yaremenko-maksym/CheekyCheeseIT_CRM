/**
 * What both public forms answer after a submit (PR #1727, fix round 2):
 * a missing captcha token, the place and the announcement of the answer, an
 * old banner after a refusal by the browser's own check, and the length of a
 * cover letter as multipart sends it.
 *
 * `useTurnstile` is REAL here (the two per-form specs mock it with a constant
 * token, so they cannot see any of this); only the Cloudflare script itself is
 * replaced by a fake `window.turnstile`.
 *
 * `testing-library/no-node-access` is off for this file: the `<script>` tag in
 * `document.head` has no role or text to query by.
 */
/* eslint-disable testing-library/no-node-access */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { ContactForm } from '@/components/marketing/contact-form'
import { VacancyApplyForm } from '@/components/marketing/vacancy-apply-form'
import * as api from '@/lib/api'
import { getDictionary } from '@/i18n/dictionaries'

const dict = getDictionary('en')
const NO_TOKEN_TEXT = dict.home.contactForm.apiErrorTurnstile
const SCRIPT_SELECTOR = 'script[src^="https://challenges.cloudflare.com/turnstile/"]'

interface WidgetOptions {
  callback: (token: string) => void
  'expired-callback': () => void
}

/** The Cloudflare script "arrives"; returns the controls of its widget. */
function installTurnstile() {
  const widget: { options: WidgetOptions | null } = { options: null }
  const reset = vi.fn()
  window.turnstile = {
    render: (_container, options) => {
      widget.options = options as WidgetOptions
      return 'widget-1'
    },
    reset,
    remove: vi.fn(),
  }
  return {
    reset,
    solve: (token: string) => act(() => widget.options!.callback(token)),
    expire: () => act(() => widget.options!['expired-callback']()),
    isRendered: () => widget.options !== null,
  }
}

async function renderInRouter(element: ReactElement) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => element }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  await screen.findByRole('button', { name: /Submit application|Send message/ })
}

const RATE_LIMITED = { ok: false, errorKind: 'rate-limited' } as const
type Answer = { ok: true } | typeof RATE_LIMITED

interface FormCase {
  form: string
  open: () => Promise<void>
  fill: (user: UserEvent) => Promise<void>
  submitName: string
  successHeading: string
  /** Mocks the network; returns the tokens of every request that was sent. */
  mockSend: (...answers: Answer[]) => string[]
}

const VACANCY_FORM: FormCase = {
  form: 'VacancyApplyForm',
  open: () =>
    renderInRouter(
      <VacancyApplyForm slug="senior-ml-engineer" vacancyTitle="Senior ML Engineer" dict={dict} />,
    ),
  fill: async (user) => {
    await user.type(screen.getByLabelText(/Full name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/Email/), 'ada@example.com')
    await user.upload(
      screen.getByLabelText(/CV/),
      new File(['%PDF-1.4 fake'], 'resume.pdf', { type: 'application/pdf' }),
    )
  },
  submitName: 'Submit application',
  successHeading: dict.vacancy.apply.successHeading,
  mockSend: (...answers) => {
    const tokens: string[] = []
    vi.spyOn(api, 'submitApplication').mockImplementation(async (_slug, formData) => {
      tokens.push(String(formData.get('turnstileToken')))
      return answers[tokens.length - 1] ?? { ok: true }
    })
    return tokens
  },
}

const CONTACT_FORM: FormCase = {
  form: 'ContactForm',
  open: () => renderInRouter(<ContactForm dict={dict} />),
  fill: async (user) => {
    await user.type(screen.getByLabelText(/^Name/), 'Ada Lovelace')
    await user.type(screen.getByLabelText(/^Email/), 'ada@example.com')
    await user.type(screen.getByLabelText(/What are you building\?/), 'We need a senior team.')
  },
  submitName: 'Send message',
  successHeading: dict.home.contactForm.successHeading,
  mockSend: (...answers) => {
    const tokens: string[] = []
    vi.spyOn(api, 'submitContact').mockImplementation(async (payload) => {
      tokens.push(payload.turnstileToken)
      return answers[tokens.length - 1] ?? { ok: true }
    })
    return tokens
  },
}

let scrollIntoView: ReturnType<typeof vi.fn>

beforeEach(() => {
  // The hook starts at once without an IntersectionObserver.
  vi.stubGlobal('IntersectionObserver', undefined)
  scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView']
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.turnstile
  document.querySelectorAll(SCRIPT_SELECTOR).forEach((tag) => tag.remove())
})

describe.each([VACANCY_FORM, CONTACT_FORM])('$form — answer after a submit', (c) => {
  const submit = (user: UserEvent) => user.click(screen.getByRole('button', { name: c.submitName }))

  describe('CR-M-1 — no captcha token', () => {
    it('blocked script: says the check did not pass and sends nothing', async () => {
      const sent = c.mockSend()
      const user = userEvent.setup()
      await c.open()
      await c.fill(user)
      await submit(user)

      expect(await screen.findByRole('alert')).toHaveTextContent(NO_TOKEN_TEXT)
      expect(sent).toEqual([])
    })

    it('blocked script: the submit asks for the script again, so "try again" can work', async () => {
      const append = vi.spyOn(document.head, 'appendChild')
      const scriptTags = () =>
        append.mock.calls
          .map(([node]) => node)
          .filter((node) => node instanceof Element && node.matches(SCRIPT_SELECTOR))
      const sent = c.mockSend()
      const user = userEvent.setup()
      await c.open()
      expect(scriptTags()).toHaveLength(1)
      scriptTags()[0]!.dispatchEvent(new Event('error'))
      await c.fill(user)
      await submit(user)
      expect(scriptTags()).toHaveLength(2)

      const turnstile = installTurnstile()
      await waitFor(() => expect(turnstile.isRendered()).toBe(true))
      turnstile.solve('token-after-reload')
      await submit(user)
      await screen.findByText(c.successHeading)
      expect(sent).toEqual(['token-after-reload'])
    })

    it('expired token: sends nothing, then sends the fresh token', async () => {
      const turnstile = installTurnstile()
      const sent = c.mockSend()
      const user = userEvent.setup()
      await c.open()
      turnstile.solve('token-1')
      await c.fill(user)
      turnstile.expire()
      await submit(user)

      expect(await screen.findByRole('alert')).toHaveTextContent(NO_TOKEN_TEXT)
      expect(sent).toEqual([])
      // The widget is already getting a new token by itself; a reset here
      // would restart the check on every click.
      expect(turnstile.reset).not.toHaveBeenCalled()

      turnstile.solve('token-2')
      await submit(user)
      await screen.findByText(c.successHeading)
      expect(sent).toEqual(['token-2'])
    })

    it('quick second submit after an error: sends nothing until the new token is there', async () => {
      const turnstile = installTurnstile()
      const sent = c.mockSend(RATE_LIMITED)
      const user = userEvent.setup()
      await c.open()
      turnstile.solve('token-1')
      await c.fill(user)
      await submit(user)
      await screen.findByRole('alert')
      expect(turnstile.reset).toHaveBeenCalledTimes(1)

      await submit(user)
      expect(screen.getByRole('alert')).toHaveTextContent(NO_TOKEN_TEXT)
      expect(sent).toEqual(['token-1'])

      turnstile.solve('token-2')
      await submit(user)
      await screen.findByText(c.successHeading)
      expect(sent).toEqual(['token-1', 'token-2'])
    })
  })

  describe('QA-M-1 — the answer is brought to the visitor', () => {
    it('error: the banner takes focus and is scrolled into view on every failed submit', async () => {
      const turnstile = installTurnstile()
      c.mockSend(RATE_LIMITED, RATE_LIMITED)
      const user = userEvent.setup()
      await c.open()
      await c.fill(user)

      for (const token of ['token-1', 'token-2']) {
        turnstile.solve(token)
        await submit(user)
        await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
        expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole('alert'))
      }
      expect(scrollIntoView).toHaveBeenCalledTimes(2)
    })

    it('success: the card takes focus and is scrolled into view', async () => {
      const turnstile = installTurnstile()
      c.mockSend()
      const user = userEvent.setup()
      await c.open()
      turnstile.solve('token-1')
      await c.fill(user)
      await submit(user)

      await screen.findByText(c.successHeading)
      const card = screen.getByRole('status')
      expect(card).toHaveFocus()
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(card)
    })

    it.each([
      { reduced: true, behavior: 'auto' },
      { reduced: false, behavior: 'smooth' },
    ])(
      'prefers-reduced-motion=$reduced scrolls with "$behavior"',
      async ({ reduced, behavior }) => {
        vi.spyOn(window, 'matchMedia').mockImplementation(
          (query) =>
            ({
              matches: reduced && query.includes('reduce'),
              addEventListener: () => {},
              removeEventListener: () => {},
            }) as unknown as MediaQueryList,
        )
        const turnstile = installTurnstile()
        c.mockSend()
        const user = userEvent.setup()
        await c.open()
        turnstile.solve('token-1')
        await c.fill(user)
        await submit(user)

        await screen.findByText(c.successHeading)
        expect(scrollIntoView).toHaveBeenLastCalledWith(expect.objectContaining({ behavior }))
      },
    )
  })

  it('QA-L-4 — an old banner goes away when the browser refuses the next submit', async () => {
    const turnstile = installTurnstile()
    const sent = c.mockSend(RATE_LIMITED)
    const user = userEvent.setup()
    await c.open()
    turnstile.solve('token-1')
    await c.fill(user)
    await submit(user)
    await screen.findByRole('alert')

    await user.clear(screen.getByLabelText(/Email/))
    await submit(user)

    expect(screen.getByText('Enter a valid email.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sent).toEqual(['token-1'])
  })
})

/** A letter of `length` characters, `breaks` of them line breaks. */
function letterOf(length: number, breaks: number): string {
  return 'a\n'.repeat(breaks) + 'a'.repeat(length - breaks * 2)
}

describe('VacancyApplyForm — QA-L-1: the cover letter is counted as multipart sends it', () => {
  // Multipart turns every line break into CRLF, so the API counts two.
  async function submitLetter(letter: string) {
    const turnstile = installTurnstile()
    const submitSpy = vi.spyOn(api, 'submitApplication').mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await VACANCY_FORM.open()
    turnstile.solve('token-1')
    await VACANCY_FORM.fill(user)
    fireEvent.change(screen.getByLabelText(/Cover letter/), { target: { value: letter } })
    await user.click(screen.getByRole('button', { name: 'Submit application' }))
    return submitSpy
  }

  it('1981 characters with 20 line breaks (2001 for the API) are refused in the form', async () => {
    const submitSpy = await submitLetter(letterOf(1981, 20))
    expect(screen.getByText(dict.vacancy.apply.errorCoverLetter)).toBeTruthy()
    expect(submitSpy).not.toHaveBeenCalled()
  })

  it('1980 characters with 20 line breaks (2000 for the API) are sent; outer spaces do not count', async () => {
    const submitSpy = await submitLetter(` ${letterOf(1980, 20)} `)
    await screen.findByText(dict.vacancy.apply.successHeading)
    const sent = String(submitSpy.mock.calls[0]![1].get('coverLetter'))
    expect(sent.replace(/\r?\n/g, '\r\n')).toHaveLength(2000)
  })
})
