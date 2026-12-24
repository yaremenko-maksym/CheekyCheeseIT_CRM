import type { InterviewDto } from '@crm/shared'

/**
 * Where a desktop drop puts the card, as the move API counts it: the index among the cards of the
 * dragged card's own senior in the target stage, excluding the card itself.
 *
 * `column` is the target stage as displayed (every senior's cards in "all" mode; it includes the
 * dragged card when the drop stays in its own stage). `overId` is the card the drop landed on, or
 * null / a stage id for the column itself (then the card goes last). The card takes the over card's
 * display slot, as dnd-kit's arrayMove does, and its index is then counted over its senior only.
 */
export function dropPosition(
  column: readonly InterviewDto[],
  dragged: InterviewDto,
  overId: string | null,
): number {
  const rest = column.filter((c) => c.id !== dragged.id)
  // no card id is null, so a null overId finds -1 like a stage id
  const overIndex = column.findIndex((c) => c.id === overId)
  // the slot in the final order: the over card's index, or the end of the column
  const at = overIndex === -1 ? rest.length : overIndex
  return rest.slice(0, at).filter((c) => c.seniorId === dragged.seniorId).length
}

/** The card's current index among its senior's cards of its own stage (display order), or -1. */
export function currentPosition(column: readonly InterviewDto[], card: InterviewDto): number {
  return column.filter((c) => c.seniorId === card.seniorId).findIndex((c) => c.id === card.id)
}
