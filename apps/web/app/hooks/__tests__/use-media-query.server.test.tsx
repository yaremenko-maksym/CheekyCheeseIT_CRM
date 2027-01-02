/** `useMediaQuery` on the server: no window, so every query reads false. */
import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { useMediaQuery } from '../use-device-class'

describe('useMediaQuery server snapshot', () => {
  it('reads false when rendered on the server', () => {
    function Probe() {
      return <span>{String(useMediaQuery('(min-width: 1px)'))}</span>
    }
    expect(renderToString(<Probe />)).toBe('<span>false</span>')
  })
})
