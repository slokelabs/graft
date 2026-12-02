import { useTranslations } from 'use-intl'
import { CommandBlock, CommandTabs } from '@/components/graft/command-block'
import { Notice } from '@/components/graft/layout'
import { useInstance } from '@/components/providers/instance'
import { Card, CardContent } from '@/components/ui/card'
import {
  dockerEnrollCommand,
  MANUAL_INSPECT_COMMAND,
  manualDownloadCommand,
  manualRunCommand,
  manualVerifyCommand,
  shellEnrollCommand,
  SYSTEMD_TIMER_COMMAND,
  systemdEnrollCommand,
} from '@/lib/commands'

type Props = {
  token: string
  installChecksum: string | null
  onCopied?: () => void
}

export function EnrollCommands({ token, installChecksum, onCopied }: Props) {
  const t = useTranslations('enroll.commands')
  const { publicUrl } = useInstance()

  return (
    <Card className="gap-0">
      <CardContent className="p-4">
        <CommandTabs
          tabs={[
            {
              id: 'shell',
              label: t('shell'),
              content: (
                <CommandBlock
                  command={shellEnrollCommand(publicUrl, token)}
                  caption={t('shellHint')}
                  onCopied={onCopied}
                />
              ),
            },
            {
              id: 'docker',
              label: t('docker'),
              content: (
                <CommandBlock
                  command={dockerEnrollCommand(publicUrl, token)}
                  caption={t('dockerHint')}
                  onCopied={onCopied}
                />
              ),
            },
            {
              id: 'systemd',
              label: t('systemd'),
              content: (
                <>
                  <p>{t('systemdEnroll')}</p>
                  <CommandBlock
                    command={systemdEnrollCommand(publicUrl, token)}
                    onCopied={onCopied}
                  />
                  <p>{t('systemdUnits')}</p>
                  <CommandBlock command={SYSTEMD_TIMER_COMMAND} />
                </>
              ),
            },
            {
              id: 'manual',
              label: t('manual'),
              content: (
                <>
                  <p>{t('download')}</p>
                  <CommandBlock command={manualDownloadCommand(publicUrl)} />
                  <p>{t('verify')}</p>
                  {installChecksum
                    ? (
                        <CommandBlock
                          command={manualVerifyCommand(installChecksum)}
                          caption={t('verifyHint')}
                        />
                      )
                    : (
                        <Notice tone="warn">{t('noChecksum')}</Notice>
                      )}
                  <p>{t('inspect')}</p>
                  <CommandBlock command={MANUAL_INSPECT_COMMAND} />
                  <p>{t('run')}</p>
                  <CommandBlock command={manualRunCommand(publicUrl, token)} onCopied={onCopied} />
                </>
              ),
            },
          ]}
        />
      </CardContent>
    </Card>
  )
}
