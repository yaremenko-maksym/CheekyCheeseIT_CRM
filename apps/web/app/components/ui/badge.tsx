import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'inline-flex items-center rounded-md border text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80',
        secondary:
          'border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80',
        destructive: 'border-transparent bg-destructive text-white shadow hover:bg-destructive/80',
        outline: 'text-foreground border-border',
        admin: 'border-yellow-500/30 bg-yellow-500/15 text-yellow-400',
        senior: 'border-blue-500/30 bg-blue-500/15 text-blue-400',
        junior: 'border-green-500/30 bg-green-500/15 text-green-400',
        hr: 'border-purple-500/30 bg-purple-500/15 text-purple-400',
        accountant: 'border-orange-500/30 bg-orange-500/15 text-orange-400',
        // Drop role - phase 1: cyan/teal pill, distinct from senior (blue)
        // and HR (purple) so the financial-proxy persona reads at a glance.
        drop: 'border-cyan-500/30 bg-cyan-500/15 text-cyan-400',
        // Status variants for project/contract/salary badges (junior hub)
        // Using CSS var tokens — no hardcoded hex values.
        'status-active': 'border-green-500/30 bg-green-500/10 text-green-400',
        'status-closed': 'border-transparent bg-secondary text-secondary-foreground',
        paid: 'border-green-500/30 bg-green-500/10 text-green-400',
        pending: 'border-transparent bg-secondary text-secondary-foreground',
        // Stryker disable next-line StringLiteral: colour only; the word in the badge carries the state
        warning: 'border-amber-500/40 bg-amber-500/10 text-amber-400',
        // Stryker disable next-line StringLiteral: colour only; the word in the badge carries the state
        failing: 'border-destructive/40 bg-destructive/15 text-red-300',
      },
      size: {
        default: 'px-2.5 py-0.5',
        // The list-row status chip (foundation 11.2): 18 px, the meta line's height.
        compact: 'h-[18px] px-1.5 py-0 leading-4',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

// forwardRef is required here: Radix `TooltipTrigger asChild` / `Slot` clones
// this element and attaches a ref to it for positioning. A plain function
// component would fail that (`Function components cannot be given refs.`)
// whenever a Badge is used as a Tooltip/Popover trigger (see
// ProjectDropShareInfo / ProjectSeniorShareInfo "Override" badges).
const Badge = React.forwardRef<HTMLDivElement, BadgeProps>(function Badge(
  { className, variant, size, ...props },
  ref,
) {
  return <div ref={ref} className={cn(badgeVariants({ variant, size }), className)} {...props} />
})

export { Badge, badgeVariants }
