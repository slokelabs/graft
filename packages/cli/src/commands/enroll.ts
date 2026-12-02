import type { GraftConfig } from '../config'
import type { PullRunResult } from './pull'
import { existsSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AgentClient } from '../client'
import {
  expandHome,
  getDefaultCertDir,
  getDefaultDataDir,
  loadConfig,
  normalizeServerUrl,
  resolveWriteConfigPath,
  saveConfig,
} from '../config'
import { atomicWriteFile } from '../deploy'
import { formatDurationSeconds } from '../duration'
import { AGENT_VERSION } from '../version'
import { executePull, printPullResult } from './pull'

export interface EnrollOptions {
  server: string
  token: string
  config?: string
  certDir?: string
  dataDir?: string
  /** Store only the host token here; config is written only with `config`. */
  tokenFile?: string
  pull?: boolean
}

export interface EnrollResult {
  /** null when only a token file was written. */
  configPath: string | null
  configWritten: boolean
  tokenFile?: string
  hostId: string
  hostName: string
  certificatesGranted: number
  pullResult?: PullRunResult
}

/** Fails early, because an enrollment token cannot be used twice. */
async function assertTokenFileWritable(tokenFile: string): Promise<void> {
  await mkdir(path.dirname(tokenFile), { recursive: true })
  const probe = `${tokenFile}.probe-${process.pid}`
  await writeFile(probe, '', { mode: 0o600, flag: 'wx' })
  await unlink(probe)
}

export async function executeEnroll(options: EnrollOptions): Promise<EnrollResult> {
  const serverUrl = normalizeServerUrl(options.server)
  const client = new AgentClient(serverUrl)
  const tokenFile = options.tokenFile
    ? path.resolve(expandHome(options.tokenFile))
    : undefined
  // With a token file the config is owned elsewhere (e.g. NixOS) unless
  // --config is passed explicitly, and an existing file is never rewritten.
  const configPath = tokenFile && !options.config
    ? null
    : resolveWriteConfigPath(options.config)
  const keepConfig = Boolean(tokenFile && configPath && existsSync(configPath))

  if (tokenFile) {
    if (configPath === tokenFile) {
      throw new Error('--token-file and --config must be different paths')
    }
    if (keepConfig) {
      await loadConfig(configPath!)
    }
    await assertTokenFileWritable(tokenFile)
  }

  const enrolled = await client.enroll(options.token.trim(), {
    platform: process.platform,
    arch: process.arch,
    agentVersion: AGENT_VERSION,
    hostname: os.hostname(),
  })

  if (tokenFile) {
    await atomicWriteFile(tokenFile, enrolled.hostToken, 0o600)
  }

  if (configPath && !keepConfig) {
    const newConfig: GraftConfig = {
      server_url: serverUrl,
      ...(tokenFile
        ? { token_file: tokenFile }
        : { token: enrolled.hostToken }),
      host_id: enrolled.host.id,
      host_name: enrolled.host.name,
      data_dir: options.dataDir ?? getDefaultDataDir(),
      poll_interval: formatDurationSeconds(enrolled.checkinIntervalSeconds || 300),
      reload_timeout: '60s',
      defaults: {
        cert_dir: options.certDir ?? getDefaultCertDir(),
        private_key_mode: '0600',
        cert_mode: '0644',
      },
    }
    await saveConfig(configPath, newConfig)
  }

  let pullResult: PullRunResult | undefined
  if (configPath && options.pull !== false) {
    pullResult = await executePull({
      config: configPath,
      ...(tokenFile
        ? { server: serverUrl, tokenFile }
        : {}),
    })
  }

  return {
    configPath,
    configWritten: Boolean(configPath && !keepConfig),
    tokenFile,
    hostId: enrolled.host.id,
    hostName: enrolled.host.name,
    certificatesGranted: enrolled.certificates.length,
    pullResult,
  }
}

export async function runEnrollCommand(options: EnrollOptions): Promise<void> {
  const result = await executeEnroll(options)
  console.log(`Enrolled host "${result.hostName}" (${result.hostId})`)
  if (result.tokenFile) {
    console.log(`Host token written to ${result.tokenFile} (mode 0600)`)
  }
  if (result.configWritten) {
    console.log(`Config written to ${result.configPath} (mode 0600)`)
  }
  console.log(`Granted certificates: ${result.certificatesGranted}`)

  if (result.pullResult) {
    console.log('')
    printPullResult(result.pullResult)
    if (!result.pullResult.ok) {
      process.exitCode = 1
    }
  }
}
