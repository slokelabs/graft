import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { EmptyStateKind } from './graphics'
import { CircleAlert, Info, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EmptyStateGraphic, IconBox } from './graphics'

type PageHeaderProps = {
  title: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  /** One short line under the title. */
  description?: ReactNode
  icon?: LucideIcon
}

export function PageHeader({ title, meta, actions, description, icon }: PageHeaderProps) {
  return (
    <header className="mb-1 flex min-h-9 flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        {icon
          ? <IconBox icon={icon} tone="plain" size="lg" className="shadow-xs" />
          : null}
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h1 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{title}</h1>
            {meta}
          </div>
          {description
            ? <p className="text-muted-foreground">{description}</p>
            : null}
        </div>
      </div>
      {actions
        ? <div className="flex flex-wrap items-center gap-2">{actions}</div>
        : null}
    </header>
  )
}

type SectionProps = {
  title: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  id?: string
  icon?: LucideIcon
}

export function Section({ title, actions, children, className, id, icon: Icon }: SectionProps) {
  return (
    <section id={id} className={cn('flex min-w-0 flex-col gap-3', className)}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold">
          {Icon
            ? <Icon className="size-4 shrink-0 text-faint" aria-hidden />
            : null}
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  )
}

type EmptyStateProps = {
  message: ReactNode
  action?: ReactNode
  title?: ReactNode
  /** Line-art illustration above the message. */
  graphic?: EmptyStateKind
  className?: string
}

/** An optional illustration and title, one sentence and, at most, one action. */
export function EmptyState({ message, action, title, graphic, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center gap-4 rounded-lg border border-dashed border-border-strong bg-card/60 px-6 py-10 text-center', className)}>
      {graphic
        ? <EmptyStateGraphic kind={graphic} />
        : null}
      <div className="flex flex-col items-center gap-1">
        {title
          ? <p className="text-base font-semibold">{title}</p>
          : null}
        <p className="max-w-md text-balance text-muted-foreground">{message}</p>
      </div>
      {action}
    </div>
  )
}

export function PropertyList({ items }: { items: Array<{ label: string, value: ReactNode }> }) {
  return (
    <dl className="rounded-lg border border-border bg-card shadow-xs">
      {items.map(item => (
        <div
          key={item.label}
          className="grid min-h-11 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 border-b border-border px-4 py-2 last:border-b-0"
        >
          <dt className="text-data text-faint">{item.label}</dt>
          <dd className="min-w-0 break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Main column plus a 300px properties rail. */
export function DetailLayout({ children, rail }: { children: ReactNode, rail: ReactNode }) {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-w-0 flex-col gap-7">{children}</div>
      <aside className="min-w-0 lg:sticky lg:top-20">{rail}</aside>
    </div>
  )
}

export function Panel({ className, children }: { className?: string, children: ReactNode }) {
  return <div className={cn('rounded-lg border border-border bg-card shadow-xs', className)}>{children}</div>
}

const notices = {
  neutral: { icon: Info, className: 'border-border bg-muted text-muted-foreground' },
  warn: { icon: TriangleAlert, className: 'border-warn/30 bg-warn/10 text-warn' },
  bad: { icon: CircleAlert, className: 'border-bad/30 bg-bad/10 text-bad' },
} as const

export function Notice({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: 'neutral' | 'warn' | 'bad'
  children: ReactNode
  className?: string
}) {
  const { icon: Icon, className: styles } = notices[tone]
  return (
    <div
      role={tone === 'bad'
        ? 'alert'
        : undefined}
      className={cn('flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5', styles, className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
