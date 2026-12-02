import type { Settings, UpdateSettingsRequest } from '@graft/contract'
import type { FormEvent, ReactNode } from 'react'
import { SettingsSchema } from '@graft/contract'
import { Check, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice } from '@/components/graft/layout'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { useLeaveGuard } from '@/lib/leave-guard'

/**
 * Draft state for one settings page. `toDraft` maps server values to input
 * values; `toPatch` returns null while the draft is invalid.
 */
export function useSettingsForm<D extends Record<string, unknown>>(
  settings: Settings,
  toDraft: (settings: Settings) => D,
  toPatch: (draft: D) => UpdateSettingsRequest | null,
) {
  const t = useTranslations('settings')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const serverDraft = JSON.stringify(toDraft(settings))
  const [baseline, setBaseline] = useState(serverDraft)
  const [draft, setDraft] = useState(() => toDraft(settings))
  const [failure, setFailure] = useState<string | null>(null)
  const dirty = JSON.stringify(draft) !== baseline
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  // Adopt refreshed server values unless the user has unsaved edits.
  useEffect(() => {
    if (dirtyRef.current)
      return
    setBaseline(serverDraft)
    setDraft(JSON.parse(serverDraft) as D)
  }, [serverDraft])

  useLeaveGuard(dirty
    ? t('unsavedWarning')
    : null)

  const set = <K extends keyof D>(key: K, value: D[K]) =>
    setDraft(previous => ({ ...previous, [key]: value }))

  const reset = () => {
    setDraft(JSON.parse(baseline) as D)
    setFailure(null)
  }

  const save = (event: FormEvent) => {
    event.preventDefault()
    setFailure(null)
    const patch = toPatch(draft)
    const parsed = patch
      ? SettingsSchema.partial().safeParse(patch)
      : null
    if (!parsed?.success) {
      setFailure(t('invalid'))
      return
    }
    void run(
      () =>
        apiRequest<{ settings: Settings }>('/api/v1/admin/settings', {
          method: 'PATCH',
          body: parsed.data,
        }),
      {
        success: t('saved'),
        onSuccess: ({ settings: next }) => {
          const saved = toDraft(next)
          setBaseline(JSON.stringify(saved))
          setDraft(saved)
        },
        onError: error => setFailure(errorMessage(error)),
      },
    )
  }

  return {
    draft,
    set,
    dirty,
    pending,
    failure,
    save,
    reset,
  }
}

type SettingsFormProps = {
  form: {
    dirty: boolean
    pending: boolean
    failure: string | null
    save: (event: FormEvent) => void
    reset: () => void
  }
  children: ReactNode
}

export function SettingsForm({ form, children }: SettingsFormProps) {
  const t = useTranslations('settings')
  const canWrite = useCanWrite()
  return (
    <form onSubmit={form.save} noValidate>
      <Card className="gap-0 overflow-hidden">
        <fieldset disabled={!canWrite} className="flex min-w-0 flex-col gap-5 p-5">
          {children}
          {form.failure
            ? <Notice tone="bad">{form.failure}</Notice>
            : null}
        </fieldset>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/40 px-5 py-3">
          <span role="status" className="mr-auto text-data text-muted-foreground">
            {form.dirty
              ? (
                  <span className="inline-flex items-center gap-2">
                    <span className="size-2 rounded-full bg-warn" aria-hidden />
                    {t('unsaved')}
                  </span>
                )
              : null}
          </span>
          <Button
            variant="outline"
            disabled={!form.dirty || form.pending}
            onClick={form.reset}
          >
            <RotateCcw aria-hidden />
            {t('discard')}
          </Button>
          <Button type="submit" disabled={!form.dirty || form.pending || !canWrite}>
            <Check aria-hidden />
            {t('save')}
          </Button>
        </div>
      </Card>
    </form>
  )
}
