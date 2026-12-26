import type { Locale } from '../locale'
import type { Dictionary } from '../dictionary'
import { en } from './en'
import { uk } from './uk'
import { ru } from './ru'
import { es } from './es'
import { pt } from './pt'

/** Locale -> Dictionary lookup for tests. A route file imports its one dictionary directly: this barrel would put all five into the route's chunk. */
export const DICTIONARIES: Record<Locale, Dictionary> = { en, uk, ru, es, pt }

export function getDictionary(locale: Locale): Dictionary {
  return DICTIONARIES[locale]
}
