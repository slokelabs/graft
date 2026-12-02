import { FileQuestion, House, RotateCw, ServerOff, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { useRefresh } from '@/components/providers/refresh'
import { Button } from '@/components/ui/button'
import { IconBox } from './graphics'

type ProblemProps = {
  kind: 'unreachable' | 'loadFailed' | 'notFound'
  onRetry?: () => void
}

const visuals = {
  unreachable: { icon: ServerOff, tone: 'bad' },
  loadFailed: { icon: TriangleAlert, tone: 'warn' },
  notFound: { icon: FileQuestion, tone: 'neutral' },
} as const

/** Full-section failure state: what failed and what to do next. */
export function Problem({ kind, onRetry }: ProblemProps) {
  const t = useTranslations('problem')
  const refresh = useRefresh()

  return (
    <div className="m-auto flex w-full max-w-md flex-col items-center gap-4 rounded-xl border border-border bg-card px-6 py-8 text-center shadow-xs">
      <IconBox {...visuals[kind]} size="lg" />
      <div className="flex flex-col gap-1">
        <h1 className="text-base font-semibold">{t(`${kind}.title`)}</h1>
        <p className="text-balance text-muted-foreground">{t(`${kind}.body`)}</p>
      </div>
      {kind === 'notFound'
        ? (
            <Button asChild>
              <Link to="/">
                <House />
                {t('home')}
              </Link>
            </Button>
          )
        : (
            <Button
              onClick={() => {
                refresh()
                onRetry?.()
              }}
            >
              <RotateCw />
              {t('retry')}
            </Button>
          )}
    </div>
  )
}
