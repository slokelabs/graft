import type { ClassValue } from 'clsx'
import { clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// `text-data` is a custom font size; without this it would be merged away as a color.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['data'],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
