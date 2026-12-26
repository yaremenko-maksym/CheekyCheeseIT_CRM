import type { Locator } from '@playwright/test'

/** For every tile of a `KpiGroup`: does its figure, or the bar in its place, start under the label? */
export const figuresUnderLabels = (group: Locator): Promise<boolean[]> =>
  group.locator('[data-slot="kpi"]').evaluateAll((tiles) =>
    tiles.map((tile) => {
      const label = tile.querySelector('dt')!.getBoundingClientRect()
      const figure = tile.querySelector('[data-slot="kpi-value"]')!.getBoundingClientRect()
      return figure.top >= label.bottom && Math.abs(figure.left - label.left) < 1
    }),
  )
