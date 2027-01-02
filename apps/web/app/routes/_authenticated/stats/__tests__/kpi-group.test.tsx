/* eslint-disable testing-library/no-node-access, testing-library/no-container --
   the shape of the list is what is tested */
import { expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { KpiGroup } from '../components/KpiGroup'

it('a valid description list: one box per pair right under the list, the term and its values right in it', () => {
  const { container } = render(
    <KpiGroup
      testId="kpis"
      items={[
        { label: 'Дохід', value: '10,00 USD', sub: 'за місяць' },
        { label: 'Баланс', value: undefined },
      ]}
    />,
  )
  const list = container.querySelector('dl')!
  expect([...list.children].map((box) => [box, ...box.children].map((el) => el.tagName))).toEqual([
    ['DIV', 'DT', 'DD', 'DD'],
    ['DIV', 'DT', 'DD'],
  ])
})

it('only a group of counts gives the room of a money figure to its labels', () => {
  const items = [{ label: 'Проєкти', value: '3' }]
  const { container } = render(
    <>
      <KpiGroup testId="counts" counts items={items} />
      <KpiGroup testId="money" items={items} />
    </>,
  )
  const boxes = [...container.querySelectorAll('[data-slot="kpi"]')]
  expect(boxes.map((box) => box.hasAttribute('data-counts'))).toEqual([true, false])
})
