import type { AgentCertManifestEntry, AgentStatusReport } from '@graft/contract'
import type { CliConfigOverrides, LoadedConfig } from '../config'
import type { TargetFiles } from '../deploy'
import type { LocalCertState, LocalHookResult, LocalState } from '../state'
import type { DeploymentTarget, TargetOverrides } from '../targets'
import { AgentClient } from '../client'
import { loadConfigWithOverrides, parseOctalMode, resolveAuthToken } from '../config'
import { computeTargetChecksums, deployBundleFiles, runReloadHook, verifyBundleChecksums, verifyDeployedFiles } from '../deploy'
import { parseDurationMs } from '../duration'
import { shortFingerprint } from '../format'
import { getCertStateKey, loadState, saveState } from '../state'
import { describeRule, hasDestinationOverride, mergeHooks, planTargets, selectGrants } from '../targets'
import { AGENT_VERSION } from '../version'

export interface PullOptions extends TargetOverrides, CliConfigOverrides {
  /** Already loaded config; the config flags are then not read again. */
  loaded?: LoadedConfig
  cert?: string
  domain?: string
  force?: boolean
  dryRun?: boolean
  json?: boolean
  quiet?: boolean
}

type HookOutput = Omit<LocalHookResult, 'ranAt'>

export interface PullCertSummary {
  certificateId: string
  commonName: string
  installPath: string
  files: TargetFiles
  action: 'deployed' | 'not_modified' | 'skipped' | 'deploy_error' | 'hook_error' | 'dry_run'
  fingerprint: string | null
  error?: string
  hooks: HookOutput[]
}

export interface PullRunResult {
  ok: boolean
  hostId: string
  hostName: string
  /** null for a standalone pull without a config file. */
  configPath: string | null
  dryRun: boolean
  statusReported: boolean
  statusReportError?: string
  warnings: string[]
  certificates: PullCertSummary[]
}

type CertReport = AgentStatusReport['certificates'][number]

// Higher wins when one certificate has several targets.
const STATUS_SEVERITY: Record<CertReport['status'], number> = {
  not_modified: 0,
  deployed: 1,
  pulled: 2,
  deploy_error: 3,
}

function errorMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : String(err)
}

interface TargetOutcome {
  summary: PullCertSummary
  report?: CertReport
}

interface PullContext {
  client: AgentClient
  token: string
  state: LocalState
  reloadTimeoutMs: number
  force: boolean
  dryRun: boolean
  warnings: string[]
}

/** Drops cached state for other targets whose files are about to be replaced. */
function invalidateOverlapping(state: LocalState, stateKey: string, files: TargetFiles): void {
  const written = new Set(Object.values(files).filter(Boolean))
  for (const [key, entry] of Object.entries(state.certificates)) {
    if (key !== stateKey && Object.values(entry.installedFiles).some(file => written.has(file))) {
      delete state.certificates[key]
    }
  }
}

async function pullTarget(
  context: PullContext,
  grant: AgentCertManifestEntry,
  target: DeploymentTarget,
): Promise<TargetOutcome> {
  const base = {
    certificateId: grant.certificateId,
    commonName: grant.commonName,
    installPath: target.installPath,
    files: target.files,
  }

  if (!grant.versionId || !grant.fingerprint) {
    return {
      summary: {
        ...base,
        action: 'skipped',
        fingerprint: null,
        error: 'No active certificate version on server',
        hooks: [],
      },
    }
  }

  const stateKey = getCertStateKey(grant.certificateId, target.key)
  const existing = context.state.certificates[stateKey]
  const now = Date.now()
  let version = {
    versionId: grant.versionId,
    versionNumber: grant.versionNumber,
    fingerprint: grant.fingerprint,
    notBefore: grant.notBefore,
    notAfter: grant.notAfter,
  }

  const record = (changes: Partial<LocalCertState> & Pick<LocalCertState, 'lastStatus' | 'lastError'>) => {
    context.state.certificates[stateKey] = {
      certificateId: grant.certificateId,
      targetKey: target.key,
      source: target.source,
      installedFiles: target.files,
      installedChecksums: existing?.installedChecksums,
      installedPermissions: existing?.installedPermissions,
      name: grant.name,
      commonName: grant.commonName,
      versionId: version.versionId,
      versionNumber: version.versionNumber,
      pulledFingerprint: existing?.pulledFingerprint ?? null,
      appliedFingerprint: existing?.appliedFingerprint ?? null,
      installPath: target.installPath,
      notBefore: version.notBefore,
      notAfter: version.notAfter,
      lastPullAt: now,
      lastAppliedAt: existing?.lastAppliedAt ?? null,
      lastHookResults: existing?.lastHookResults ?? [],
      ...changes,
    }
  }

  const fail = (message: string, changes: Partial<LocalCertState> = {}): TargetOutcome => {
    record({ ...changes, lastStatus: 'deploy_error', lastError: message })
    return {
      summary: {
        ...base,
        action: 'deploy_error',
        fingerprint: version.fingerprint,
        error: message,
        hooks: [],
      },
      report: {
        certificateId: grant.certificateId,
        versionId: version.versionId,
        fingerprint: version.fingerprint,
        status: 'deploy_error',
        error: message,
      },
    }
  }

  if (target.conflict) {
    return fail(target.conflict)
  }

  let localFilesOk = false
  let cachedFingerprint: string | undefined
  if (
    !context.force
    && existing?.appliedFingerprint
    && (!existing.pulledFingerprint || existing.pulledFingerprint === existing.appliedFingerprint)
  ) {
    const diskCheck = await verifyDeployedFiles(target, {
      expectedChecksums: existing.installedChecksums,
      expectedFingerprint: existing.appliedFingerprint,
    })
    localFilesOk = diskCheck.ok
    if (localFilesOk) {
      cachedFingerprint = existing.appliedFingerprint
    }
  }

  let fetched
  try {
    fetched = await context.client.getBundle(context.token, grant.certificateId, cachedFingerprint)
  }
  catch (err) {
    return fail(`Failed to fetch bundle: ${errorMessage(err)}`)
  }

  if (fetched.status === 304) {
    if (!cachedFingerprint) {
      return fail('Server returned HTTP 304 for an unconditional bundle request')
    }
    const fingerprint = cachedFingerprint
    record({
      pulledFingerprint: existing?.pulledFingerprint ?? fingerprint,
      appliedFingerprint: existing?.appliedFingerprint ?? fingerprint,
      lastAppliedAt: existing?.lastAppliedAt ?? now,
      lastStatus: 'not_modified',
      lastError: null,
    })
    return {
      summary: {
        ...base,
        action: 'not_modified',
        fingerprint,
        hooks: [],
      },
      report: {
        certificateId: grant.certificateId,
        versionId: grant.versionId,
        fingerprint,
        status: 'not_modified',
      },
    }
  }

  const { bundle } = fetched
  version = {
    versionId: bundle.versionId,
    versionNumber: bundle.versionNumber,
    fingerprint: bundle.fingerprint,
    notBefore: bundle.notBefore,
    notAfter: bundle.notAfter,
  }

  // Verify SHA-256 checksums BEFORE writing any file
  const checksumCheck = verifyBundleChecksums(bundle)
  if (!checksumCheck.ok) {
    return fail(`Checksum verification failed: ${checksumCheck.mismatches.join('; ')}`)
  }

  if (context.dryRun) {
    return {
      summary: {
        ...base,
        action: 'dry_run',
        fingerprint: bundle.fingerprint,
        hooks: target.reloadHooks.map(command => ({
          command,
          exitCode: 0,
          stdout: '[dry-run] skipped',
          stderr: '',
        })),
      },
    }
  }

  invalidateOverlapping(context.state, stateKey, target.files)
  try {
    const { warnings } = await deployBundleFiles(target, bundle)
    context.warnings.push(...warnings)
  }
  catch (err) {
    // Files may be partially replaced, so the next pull must not get a 304.
    return fail(`Failed to write certificate files: ${errorMessage(err)}`, {
      pulledFingerprint: bundle.fingerprint,
      appliedFingerprint: null,
      installedChecksums: undefined,
      installedPermissions: undefined,
    })
  }
  const deployedChecksums = computeTargetChecksums(target.files, bundle)
  const deployedPermissions = {
    ...(target.group !== undefined
      ? { group: target.group }
      : {}),
    privateKeyMode: target.privateKeyMode,
    certMode: target.certMode,
  }

  // Reload hooks run only after files were actually written.
  const hookResults: LocalHookResult[] = []
  let hookError: string | null = null
  for (const command of target.reloadHooks) {
    const res = await runReloadHook(command, context.reloadTimeoutMs, {
      GRAFT_CERT_ID: bundle.certificateId,
      GRAFT_CERT_CN: bundle.commonName,
      GRAFT_CERT_DIR: target.installPath,
      GRAFT_CERT_FINGERPRINT: bundle.fingerprint,
      GRAFT_CERT_FILE: target.files.cert ?? '',
      GRAFT_KEY_FILE: target.files.key ?? '',
      GRAFT_CHAIN_FILE: target.files.chain ?? '',
      GRAFT_FULLCHAIN_FILE: target.files.fullchain ?? '',
    })
    hookResults.push({
      command: res.command,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      ranAt: Date.now(),
    })
    if (res.exitCode !== 0) {
      hookError = `Reload hook exited with code ${res.exitCode}: ${res.stderr.trim() || res.command}`
    }
  }

  const status = hookError ? 'pulled' : 'deployed'
  const previousApplied = localFilesOk && !context.force && existing?.appliedFingerprint !== bundle.fingerprint
    ? existing
    : undefined
  record({
    pulledFingerprint: bundle.fingerprint,
    appliedFingerprint: hookError
      ? (previousApplied?.appliedFingerprint ?? null)
      : bundle.fingerprint,
    lastAppliedAt: hookError
      ? (previousApplied?.lastAppliedAt ?? null)
      : Date.now(),
    installedChecksums: deployedChecksums,
    installedPermissions: deployedPermissions,
    lastStatus: status,
    lastError: hookError,
    lastHookResults: hookResults,
  })
  return {
    summary: {
      ...base,
      action: hookError ? 'hook_error' : 'deployed',
      fingerprint: bundle.fingerprint,
      ...(hookError
        ? { error: hookError }
        : {}),
      hooks: hookResults.map(({ ranAt: _ranAt, ...hook }) => hook),
    },
    report: {
      certificateId: bundle.certificateId,
      versionId: bundle.versionId,
      fingerprint: bundle.fingerprint,
      status,
      ...(hookError
        ? { error: hookError }
        : {}),
    },
  }
}

export async function executePull(options: PullOptions = {}): Promise<PullRunResult> {
  const overrides: TargetOverrides = {
    installPath: options.installPath,
    certFile: options.certFile,
    keyFile: options.keyFile,
    chainFile: options.chainFile,
    fullchainFile: options.fullchainFile,
    group: options.group,
    keyMode: options.keyMode,
    certMode: options.certMode,
    reloadCmd: mergeHooks(options.reloadCmd),
  }
  for (const mode of [overrides.keyMode, overrides.certMode]) {
    if (mode !== undefined) {
      parseOctalMode(mode)
    }
  }

  const { path: configPath, config } = options.loaded ?? await loadConfigWithOverrides(options)
  const token = await resolveAuthToken(config)
  const client = new AgentClient(config.server_url)
  const agentConfig = await client.getConfig(token)
  const grants = agentConfig.certificates

  const needsSelector = hasDestinationOverride(overrides) || Boolean(overrides.reloadCmd?.length)
  if (needsSelector && !options.cert && !options.domain && grants.length > 1) {
    throw new Error(
      `This host has ${grants.length} granted certificates; pass -d <domain> or --cert <id> `
      + 'with --cert-file, --key-file, --chain-file, --fullchain-file, --install-path, or --reload-cmd',
    )
  }
  const selected = selectGrants(grants, { id: options.cert, domain: options.domain })

  const { targets, unmatchedRules } = planTargets(config, grants, overrides, selected)

  const state = await loadState(config.data_dir)
  state.hostId = agentConfig.host.id
  state.hostName = agentConfig.host.name

  const warnings = unmatchedRules.map(
    rule => `[[certificates]] rule ${describeRule(rule)} matches no granted certificate`,
  )
  const context: PullContext = {
    client,
    token,
    state,
    reloadTimeoutMs: parseDurationMs(config.reload_timeout),
    force: Boolean(options.force),
    dryRun: Boolean(options.dryRun),
    warnings,
  }

  const reportCerts: CertReport[] = []
  const reportHooks: AgentStatusReport['hooks'] = []
  const summaries: PullCertSummary[] = []

  for (const grant of selected) {
    const planned = targets.get(grant.certificateId) ?? []

    // Forget config targets that no longer exist. Flag-driven runs keep them.
    if (planned.every(target => target.source === 'config')) {
      const keys = new Set(planned.map(target => getCertStateKey(grant.certificateId, target.key)))
      for (const [key, entry] of Object.entries(state.certificates)) {
        if (entry.certificateId === grant.certificateId && entry.source === 'config' && !keys.has(key)) {
          delete state.certificates[key]
        }
      }
    }

    let report: CertReport | undefined
    for (const target of planned) {
      const outcome = await pullTarget(context, grant, target)
      summaries.push(outcome.summary)
      if (!outcome.report) {
        continue
      }
      if (!report || STATUS_SEVERITY[outcome.report.status] > STATUS_SEVERITY[report.status]) {
        report = outcome.report
      }
      if (outcome.report.status === 'not_modified') {
        continue
      }
      reportHooks.push(...outcome.summary.hooks.map(hook => ({ certificateId: grant.certificateId, ...hook })))
    }
    if (report) {
      reportCerts.push(report)
    }
  }

  let hasFailure = summaries.some(s => s.action === 'deploy_error' || s.action === 'hook_error')
  let statusReported = false
  let statusReportError: string | undefined

  if (!options.dryRun) {
    state.lastRunAt = Date.now()
    await saveState(config.data_dir, state)

    try {
      await client.reportStatus(token, {
        agentVersion: AGENT_VERSION,
        platform: process.platform,
        arch: process.arch,
        certificates: reportCerts,
        hooks: reportHooks,
      })
      statusReported = true
    }
    catch (err) {
      statusReportError = errorMessage(err)
      hasFailure = true
    }
  }

  return {
    ok: !hasFailure,
    hostId: agentConfig.host.id,
    hostName: agentConfig.host.name,
    configPath,
    dryRun: Boolean(options.dryRun),
    statusReported,
    statusReportError,
    warnings: [
      ...new Set(warnings),
    ],
    certificates: summaries,
  }
}

export function printPullResult(result: PullRunResult, asJson = false): void {
  if (asJson) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  const prefix = result.dryRun ? '[dry-run] ' : ''
  console.log(`${prefix}Host: ${result.hostName} (${result.hostId})`)

  if (result.certificates.length === 0) {
    console.log('No certificates granted to this host.')
  }
  else {
    for (const cert of result.certificates) {
      const fp = shortFingerprint(cert.fingerprint)
      console.log(
        `  - ${cert.commonName} (${cert.certificateId}): ${cert.action} [fp=${fp}] -> ${cert.installPath}`,
      )
      if (cert.error) {
        console.error(`    error: ${cert.error}`)
      }
      for (const hook of cert.hooks) {
        const status = hook.exitCode === 0
          ? 'ok'
          : `exit ${hook.exitCode}`
        console.log(`    hook [${status}]: ${hook.command}`)
        if (hook.exitCode !== 0 && hook.stderr.trim()) {
          console.error(`    stderr: ${hook.stderr.trim()}`)
        }
      }
    }
  }

  for (const warning of result.warnings) {
    console.error(`Warning: ${warning}`)
  }
  if (result.statusReportError) {
    console.error(`Failed to report status to server: ${result.statusReportError}`)
  }
}
