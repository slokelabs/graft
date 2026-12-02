import type { AgentConfigResponse } from '@graft/contract'
import type { GraftConfig } from '../config'
import { AgentClient } from '../client'
import {
  getDefaultCertDir,
  getDefaultDataDir,

  normalizeServerUrl,
  resolveWriteConfigPath,
  saveConfig,
} from '../config'
import { formatDurationSeconds } from '../duration'
import { formatTable, shortFingerprint } from '../format'
import { planTargets } from '../targets'

export interface RegisterOptions {
  server: string
  token: string
  config?: string
  certDir?: string
  dataDir?: string
}

export interface RegisterResult {
  configPath: string
  config: GraftConfig
  agentConfig: AgentConfigResponse
}

export async function executeRegister(options: RegisterOptions): Promise<RegisterResult> {
  const serverUrl = normalizeServerUrl(options.server)
  const token = options.token.trim()
  const client = new AgentClient(serverUrl)
  // Resolved first so an unwritable target ("-") fails before any request.
  const configPath = resolveWriteConfigPath(options.config)

  const agentConfig = await client.getConfig(token)

  const newConfig: GraftConfig = {
    server_url: serverUrl,
    token,
    host_id: agentConfig.host.id,
    host_name: agentConfig.host.name,
    data_dir: options.dataDir ?? getDefaultDataDir(),
    poll_interval: formatDurationSeconds(agentConfig.checkinIntervalSeconds || 300),
    reload_timeout: '60s',
    defaults: {
      cert_dir: options.certDir ?? getDefaultCertDir(),
      private_key_mode: '0600',
      cert_mode: '0644',
    },
  }

  await saveConfig(configPath, newConfig)

  return {
    configPath,
    config: newConfig,
    agentConfig,
  }
}

export async function runRegisterCommand(options: RegisterOptions): Promise<void> {
  const { configPath, config, agentConfig } = await executeRegister(options)

  console.log(`Registered host "${agentConfig.host.name}" (${agentConfig.host.id})`)
  console.log(`Config written to ${configPath} (mode 0600)`)
  console.log('')

  if (agentConfig.certificates.length === 0) {
    console.log('No certificates are currently granted to this host.')
    return
  }

  console.log('Granted certificate plan:')
  const plan = planTargets(config, agentConfig.certificates)
  const rows = agentConfig.certificates.flatMap(cert =>
    (plan.targets.get(cert.certificateId) ?? []).map(target => [
      cert.certificateId,
      cert.commonName,
      shortFingerprint(cert.fingerprint),
      target.installPath,
      target.reloadHooks.length > 0
        ? target.reloadHooks.join('; ')
        : '-',
    ]),
  )
  console.log(formatTable([
    'CERT ID',
    'COMMON NAME',
    'FINGERPRINT',
    'INSTALL PATH',
    'HOOKS',
  ], rows))
}
