import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { focusMovedCard, interviewCardId } from '../focus-moved-card'

const TICK = 50
const element = (id: string) => document.getElementById(id)!
const CARD = `<button id="${interviewCardId('i-1')}"></button>`

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML =
    '<main id="main" tabindex="-1"><h1 id="heading" tabindex="-1"></h1><input id="field" /><div id="column"></div></main>'
})
afterEach(() => vi.useRealTimers())

const move = () => focusMovedCard('i-1', () => element('heading'))

describe('focusMovedCard', () => {
  it('follows the card into its new place, also when the old one still held the focus', () => {
    element('column').innerHTML = CARD
    move()
    vi.advanceTimersByTime(TICK)
    const old = element(interviewCardId('i-1'))
    expect(old).toHaveFocus()

    element('column').innerHTML = CARD
    expect(document.body).toHaveFocus()
    vi.advanceTimersByTime(TICK)
    expect(element(interviewCardId('i-1'))).not.toBe(old)
    expect(element(interviewCardId('i-1'))).toHaveFocus()
  })

  it('takes the focus from <main>, where a click on a card leaves it', () => {
    element('column').innerHTML = CARD
    element('main').focus()
    move()
    vi.advanceTimersByTime(TICK)
    expect(element(interviewCardId('i-1'))).toHaveFocus()
  })

  it('goes to the fallback, without a scroll, when the card is not on the screen', () => {
    const focus = vi.spyOn(element('heading'), 'focus')
    move()
    vi.advanceTimersByTime(TICK)
    expect(element('heading')).toHaveFocus()
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  })

  it('leaves a focus the user has, and waits for the closing stage list to give it up', () => {
    element('column').innerHTML = CARD
    element('field').focus()
    move()
    vi.advanceTimersByTime(TICK * 4)
    expect(element('field')).toHaveFocus()
    element('field').remove()
    vi.advanceTimersByTime(TICK)
    expect(element(interviewCardId('i-1'))).toHaveFocus()
  })

  it('stops after a second and survives a page that is gone', () => {
    focusMovedCard('i-1', () => null)
    vi.advanceTimersByTime(950)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(TICK)
    expect(vi.getTimerCount()).toBe(0)
    expect(document.body).toHaveFocus()
  })
})
