import { expect, it } from 'vitest'
import { emptyReceiptState } from '../../../ReceiptInput'
import { uploadFailure } from '../receipt-upload'

it('a file nobody knows the outcome of is «unknown», never a refusal', () => {
  const file = new File(['x'], 'IMG_0001.jpg')
  expect(uploadFailure(emptyReceiptState())).toEqual({ kind: 'unknown' })
  expect(uploadFailure({ ...emptyReceiptState(), file })).toEqual({ kind: 'unknown' })
})
