import { mockup, states, themes, widths } from './public-invoice.mjs'

export const frames = () => [
  ...themes.flatMap((theme) => [
    ...widths.flatMap((width) => [
      ...states.map((state) => mockup({ width, theme, state })),
      mockup({ width, theme, salary: true }),
    ]),
    ...[375, 1440].map((width) => mockup({ width, theme, lang: 'en' })),
  ]),
  ...['uk', 'en'].map((lang) => mockup({ width: 794, theme: 'light', paper: true, lang })),
]
