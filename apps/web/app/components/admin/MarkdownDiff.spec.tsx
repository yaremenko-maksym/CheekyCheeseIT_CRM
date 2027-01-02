import { beforeEach, describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { MarkdownDiff } from './MarkdownDiff'

const renderDiff = (ui: React.ReactElement) => render(<I18nTestProvider>{ui}</I18nTestProvider>)

describe('MarkdownDiff', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it('shows empty state when texts are identical', () => {
    renderDiff(<MarkdownDiff oldText="same content" newText="same content" />)
    expect(screen.getByTestId('markdown-diff-empty')).toBeInTheDocument()
    expect(
      screen.getByText('Змін немає. Вміст такий самий, як у поточній версії.'),
    ).toBeInTheDocument()
  })

  it('shows initial state when oldText is empty', () => {
    renderDiff(<MarkdownDiff oldText="" newText="new content here" />)
    expect(screen.getByTestId('markdown-diff-initial')).toBeInTheDocument()
    expect(
      screen.getByText('Перша публікація: весь вміст буде додано як новий.'),
    ).toBeInTheDocument()
  })

  it('renders added and removed parts for actual diff', () => {
    renderDiff(<MarkdownDiff oldText="line one" newText="line two" />)
    const diff = screen.getByTestId('markdown-diff')
    expect(diff).toBeInTheDocument()
    expect(diff).toHaveTextContent('- line one')
    expect(diff).toHaveTextContent('+ line two')
  })

  it('shows a change of the outer whitespace, because the exact text is published', () => {
    renderDiff(<MarkdownDiff oldText="clause" newText="    clause" />)
    expect(screen.getByTestId('markdown-diff').textContent).toBe('- clause+     clause')
  })

  it.each([
    ['Windows line endings', 'one\r\ntwo\r\n', 'one\ntwo\n'],
    ['the newline at the end', 'one\ntwo', 'one\ntwo\n'],
  ])('says it in words when only %s differ', (_what, was, now) => {
    renderDiff(<MarkdownDiff oldText={was} newText={now} />)
    expect(screen.getByTestId('markdown-diff-endings')).toHaveTextContent(
      'Змінено лише кінці рядків, текст той самий.',
    )
  })

  it('a changed last line is marked once, whether or not a newline follows it', () => {
    renderDiff(<MarkdownDiff oldText={'one\r\ntwo'} newText={'one\nthree\n'} />)
    expect(screen.getByTestId('markdown-diff').textContent).toBe('  one- two+ three')
  })
})
