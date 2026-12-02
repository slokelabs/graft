import { Plus, Server } from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'

/** Header shortcuts to the two create flows; viewers cannot create anything. */
export function QuickActions() {
  const certificates = useTranslations('certificates')
  const hosts = useTranslations('hosts')
  const canWrite = useCanWrite()

  if (!canWrite)
    return null

  return (
    <>
      <Button variant="outline" asChild>
        <Link to="/hosts/new">
          <Server aria-hidden />
          {hosts('add')}
        </Link>
      </Button>
      <Button asChild>
        <Link to="/certificates/new">
          <Plus aria-hidden />
          {certificates('request')}
        </Link>
      </Button>
    </>
  )
}
