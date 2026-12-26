import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { FileTypeIcon } from '../components/FileTypeIcon'

it.each([
  ['image/png', 'lucide-image'],
  ['application/pdf', 'lucide-file-text'],
  ['application/zip', 'lucide-file'],
])('%s', (mimeType, name) => {
  const { container } = render(<FileTypeIcon mimeType={mimeType} />)
  // eslint-disable-next-line testing-library/no-node-access -- a decorative icon has no role to ask for
  const icon = container.firstElementChild!
  expect([...icon.classList]).toContain(name)
  expect(icon).toHaveAttribute('aria-hidden', 'true')
})
