import type { VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import { cn } from '@/lib/utils'

export const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md border text-sm font-medium transition-[color,background-color,border-color,opacity,box-shadow] disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-85',
        outline: 'border-border bg-card text-foreground shadow-xs hover:border-border-strong hover:bg-muted',
        secondary: 'border-transparent bg-muted text-foreground hover:border-border-strong',
        ghost: 'border-transparent text-foreground hover:bg-muted',
        destructive: 'border-bad bg-bad text-on-bad shadow-xs hover:opacity-85',
        link: 'border-transparent text-link underline-offset-2 hover:underline',
      },
      size: {
        'default': 'h-9 px-3.5 [&_svg]:size-4',
        'sm': 'h-8 gap-1.5 px-2.5 [&_svg]:size-3.5',
        'icon': 'size-9 [&_svg]:size-4',
        'icon-sm': 'size-7 [&_svg]:size-3.5',
        'inline': 'h-auto gap-1.5 p-0 [&_svg]:size-3.5',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

type ButtonProps = ComponentProps<'button'>
  & VariantProps<typeof buttonVariants> & { asChild?: boolean }

export function Button({ className, variant, size, asChild, type, ...props }: ButtonProps) {
  const Component = asChild ? Slot : 'button'
  return (
    <Component
      type={asChild
        ? type
        : (type ?? 'button')}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}
