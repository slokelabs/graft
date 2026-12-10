import type { AgentConfigResponse } from '@graft/contract'
import type { CliConfigOverrides } from '../config'
import type { LocalCertState } from '../state'
import { AgentClient } from '../client'
import { isStdinConfigPath, loadConfigWithOverrides, resolveAuthToken } from '../config'
import { verifyDeployedFiles } from '../deploy'
import { formatTable, formatTimestamp, shortFingerprint } from '../format'
import { getCertStateKey, loadState } from '../state'
import { indexDeploymentTargets, matchGrants, planTargets, planTrackedTargets } from '../targets'

export interface StatusOptions extends CliConfigOverrides {
  json?: boolean
}

export interface CertificateStatusRow {
  certificateId: string
  commonName: string
  localFingerprint: string | null
  serverFingerprint: string | null
  installPath: string
  lastPullAt: number | null
  lastHookSummary: string
  syncState:
    | 'in_sync'
    | 'behind'
    | 'drifted'
    | 'deploy_error'
    | 'hook_error'
    | 'not_pulled'
    | 'local_only'
    | 'unknown'
}

export interface StatusResult {
  /** "-" for stdin; null without a config file. */
  configPath: string | null
  serverUrl: string
  hostId: string | null
  hostName: string | null
  serverReachable: boolean
  serverError: string | null
  lastRunAt: number | null
  certificates: CertificateStatusRow[]
}

function summarizeHooks(local?: LocalCertState): string {
  if (!local || local.lastHookResults.length === 0) {
    return '-'
  }
  const failed = local.lastHookResults.find(h => h.exitCode !== 0)
  if (failed) {
    return `fail (exit ${failed.exitCode})`
  }
  return `ok (${local.lastHookResults.length})`
}

export async function executeStatus(options: StatusOptions = {}): Promise<StatusResult> {
  const { path: configPath, config } = await loadConfigWithOverrides(options)
  const state = await loadState(config.data_dir)

  let serverConfig: AgentConfigResponse | null = null
  let serverReachable = false
  let serverError: string | null = null

  try {
    const token = await resolveAuthToken(config)
    const client = new AgentClient(config.server_url)
    serverConfig = await client.getConfig(token)
    serverReachable = true
  }
  catch (err) {
    serverReachable = false
    serverError = err instanceof Error
      ? err.message
      : String(err)
  }

  const grants = serverConfig?.certificates ?? []
  const serverGrants = new Map(grants.map(grant => [grant.certificateId, grant]))
  const plan = planTargets(config, grants)
  const plannedTargets = indexDeploymentTargets(serverReachable
    ? plan
    : planTrackedTargets(config, state))

  // One entry per certificate and destination.
  const entries = new Map<string, { certId: string, local?: LocalCertState, installPath: string }>()
  for (const [key, local] of Object.entries(state.certificates)) {
    entries.set(key, { certId: local.certificateId, local, installPath: local.installPath })
  }
  const tracked = new Set(Object.values(state.certificates).map(local => local.certificateId))
  const declared = new Set(
    (config.certificates ?? []).flatMap(rule => matchGrants(grants, rule).map(grant => grant.certificateId)),
  )
  for (const [certId, targets] of plan.targets) {
    if (tracked.has(certId) && !declared.has(certId)) {
      continue
    }
    for (const target of targets) {
      const key = getCertStateKey(certId, target.key)
      if (!entries.has(key)) {
        entries.set(key, { certId, installPath: target.installPath })
      }
    }
  }

  const rows: CertificateStatusRow[] = []

  for (const [key, { certId, local, installPath }] of entries) {
    const grant = serverGrants.get(certId)

    const commonName = grant?.commonName ?? local?.commonName ?? certId
    const localFp = local?.appliedFingerprint ?? local?.pulledFingerprint ?? null
    const serverFp = grant?.fingerprint ?? null

    let syncState: CertificateStatusRow['syncState']
    if (local?.lastStatus === 'deploy_error') {
      syncState = 'deploy_error'
    }
    else if (local?.lastHookResults.some(h => h.exitCode !== 0)) {
      syncState = 'hook_error'
    }
    else if (serverReachable) {
      if (!grant) {
        syncState = 'local_only'
      }
      else if (!grant.fingerprint) {
        syncState = 'not_pulled'
      }
      else if (local?.appliedFingerprint === grant.fingerprint) {
        syncState = 'in_sync'
      }
      else if (!local) {
        syncState = 'not_pulled'
      }
      else {
        syncState = 'behind'
      }
    }
    else {
      syncState = local?.appliedFingerprint ? 'unknown' : 'not_pulled'
    }

    if (local?.appliedFingerprint && (syncState === 'in_sync' || syncState === 'unknown')) {
      const spec = plannedTargets.get(key) ?? { files: local.installedFiles, ...local.installedPermissions }
      const diskCheck = await verifyDeployedFiles(spec, {
        expectedChecksums: local.installedChecksums,
        expectedFingerprint: local.appliedFingerprint,
        allowUnreadableContent: true,
      })
      if (!diskCheck.ok) {
        syncState = 'drifted'
      }
    }

    rows.push({
      certificateId: certId,
      commonName,
      localFingerprint: localFp,
      serverFingerprint: serverFp,
      installPath,
      lastPullAt: local?.lastPullAt ?? null,
      lastHookSummary: summarizeHooks(local),
      syncState,
    })
  }

  return {
    configPath,
    serverUrl: config.server_url,
    hostId: serverConfig?.host.id ?? config.host_id ?? state.hostId ?? null,
    hostName: serverConfig?.host.name ?? config.host_name ?? state.hostName ?? null,
    serverReachable,
    serverError,
    lastRunAt: state.lastRunAt ?? null,
    certificates: rows,
  }
}

export async function runStatusCommand(options: StatusOptions = {}): Promise<void> {
  const result = await executeStatus(options)

  if (options.json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  const configSource = result.configPath === null
    ? 'none (flags and environment)'
    : isStdinConfigPath(result.configPath)
      ? 'stdin'
      : result.configPath
  console.log(`Config: ${configSource}`)
  console.log(
    `Host:   ${result.hostName ?? 'unknown'}${result.hostId
      ? ` (${result.hostId})`
      : ''}`,
  )
  console.log(
    `Server: ${result.serverUrl} (${result.serverReachable
      ? 'reachable'
      : `unreachable: ${result.serverError}`})`,
  )
  console.log(`Last Run: ${formatTimestamp(result.lastRunAt)}`)
  console.log('')

  if (result.certificates.length === 0) {
    console.log('No certificates tracked locally or granted on server.')
    return
  }

  const tableRows = result.certificates.map(c => [
    c.certificateId,
    c.commonName,
    shortFingerprint(c.localFingerprint),
    c.installPath,
    formatTimestamp(c.lastPullAt),
    c.lastHookSummary,
    c.syncState,
  ])

  console.log(
    formatTable(
      [
        'CERT ID',
        'COMMON NAME',
        'FINGERPRINT',
        'INSTALL PATH',
        'LAST PULL',
        'LAST HOOK',
        'SYNC',
      ],
      tableRows,
    ),
  )
}
