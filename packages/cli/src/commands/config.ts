import type { GraftConfig } from '../config'
import { existsSync } from 'node:fs'
import {
  getDefaultCertDir,
  getDefaultDataDir,

  loadConfig,
  resolveWriteConfigPath,
  saveConfig,
  serializeRedactedConfig,
} from '../config'

export async function runConfigShowCommand(options: { config?: string } = {}): Promise<void> {
  const { path: configPath, config } = await loadConfig(options.config)
  console.log(`# Config path: ${configPath}`)
  console.log(serializeRedactedConfig(config).trimEnd())
}

export async function runConfigInitCommand(options: {
  config?: string
  force?: boolean
} = {}): Promise<void> {
  const configPath = resolveWriteConfigPath(options.config)
  if (existsSync(configPath) && !options.force) {
    throw new Error(
      `Config file already exists at ${configPath}. Pass --force to overwrite it.`,
    )
  }

  const starter: GraftConfig = {
    server_url: 'https://graft.example.com',
    token: 'gft_hst_replace_me',
    data_dir: getDefaultDataDir(),
    poll_interval: '5m',
    reload_timeout: '60s',
    defaults: {
      cert_dir: getDefaultCertDir(),
      private_key_mode: '0600',
      cert_mode: '0644',
    },
  }

  await saveConfig(configPath, starter)
  console.log(`Initialized config at ${configPath} (mode 0600)`)
  console.log('Update "server_url" and "token", or run "graft enroll" to enroll automatically.')
}
