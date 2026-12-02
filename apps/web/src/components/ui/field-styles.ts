/** Shared surface of text fields and select triggers: quiet at rest, firmer on hover, ringed on focus. */
export const fieldClass = [
  'w-full min-w-0 rounded-md border border-border bg-card px-3 text-sm text-foreground shadow-xs transition-[border-color,outline-color]',
  'hover:border-border-strong focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/30',
  'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border',
  'aria-invalid:border-bad aria-invalid:hover:border-bad',
].join(' ')
