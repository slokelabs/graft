import type { AgentCertManifestEntry } from '@graft/contract'
import type { CertificateOverride, GraftConfig } from './config'
import type { DeploymentSpec, TargetFiles } from './deploy'
import type { LocalState } from './state'
import path from 'node:path'
import { certificateCoversHostname, normalizeDnsName } from '@graft/contract'
import { expandHome, parseOctalMode } from './config'
import { sanitizeCommonName, sha256Hex } from './deploy'
import { getCertStateKey } from './state'

export type GrantIdentity = Pick<AgentCertManifestEntry, 'certificateId' | 'commonName' | 'subjectAltNames'>

export interface CertSelector {
  id?: string
  domain?: string
}

/** Destination, permission, and hook flags given to `graft pull`. */
export interface TargetOverrides {
  installPath?: string
  certFile?: string
  keyFile?: string
  chainFile?: string
  fullchainFile?: string
  group?: string
  keyMode?: string
  certMode?: string
  reloadCmd?: string[]
}

export interface DeploymentTarget extends DeploymentSpec {
  /** Fingerprint of the destination, group, and modes. */
  key: string
  /** Directory shown to users and exported to hooks as GRAFT_CERT_DIR. */
  installPath: string
  reloadHooks: string[]
  source: 'config' | 'cli'
  /** Set when another target would write one of the same files. */
  conflict?: string
}

export interface TargetPlan {
  targets: Map<string, DeploymentTarget[]>
  unmatchedRules: CertificateOverride[]
}

export function indexDeploymentTargets(plan: TargetPlan): Map<string, DeploymentTarget> {
  const indexed = new Map<string, DeploymentTarget>()
  for (const [certId, targets] of plan.targets) {
    for (const target of targets) {
      indexed.set(getCertStateKey(certId, target.key), target)
    }
  }
  return indexed
}

export function planTrackedTargets(config: GraftConfig, state: LocalState): TargetPlan {
  const grants = new Map<string, GrantIdentity>()
  for (const { certificateId, commonName } of Object.values(state.certificates)) {
    grants.set(certificateId, {
      certificateId,
      commonName,
      subjectAltNames: [commonName],
    })
  }
  return planTargets(config, [
    ...grants.values(),
  ])
}

/**
 * Returns the grants matching a domain. Exact commonName or SAN matches win;
 * otherwise any certificate covering the hostname (RFC 6125) matches.
 */
export function selectByDomain<T extends GrantIdentity>(grants: T[], domain: string): T[] {
  const wanted = normalizeDnsName(domain)
  const exact = grants.filter(grant =>
    [grant.commonName, ...grant.subjectAltNames].some(name => normalizeDnsName(name) === wanted),
  )
  if (exact.length > 0) {
    return exact
  }
  return grants.filter(grant => certificateCoversHostname(grant.subjectAltNames, wanted).matched)
}

/** Grants matching every field present in the selector. */
export function matchGrants<T extends GrantIdentity>(grants: T[], selector: CertSelector): T[] {
  const byId = selector.id
    ? grants.filter(grant => grant.certificateId === selector.id)
    : grants
  return selector.domain
    ? selectByDomain(byId, selector.domain)
    : byId
}

function describeGrants(grants: GrantIdentity[]): string {
  if (grants.length === 0) {
    return '  (none)'
  }
  return grants
    .map(grant => `  ${grant.certificateId}  ${grant.commonName}  [${grant.subjectAltNames.join(', ')}]`)
    .join('\n')
}

/** Applies `--cert` / `--domain`, requiring them to identify exactly one grant. */
export function selectGrants<T extends GrantIdentity>(grants: T[], selector: CertSelector): T[] {
  if (!selector.id && !selector.domain) {
    return grants
  }
  const label = [
    selector.id
      ? `--cert ${selector.id}`
      : '',
    selector.domain
      ? `--domain ${selector.domain}`
      : '',
  ].filter(Boolean).join(' ')
  const matched = matchGrants(grants, selector)
  if (matched.length === 0) {
    throw new Error(`No granted certificate matches ${label}. Granted certificates:\n${describeGrants(grants)}`)
  }
  if (matched.length > 1) {
    throw new Error(`${label} is ambiguous; pass --cert <id> to pick one of:\n${describeGrants(matched)}`)
  }
  return matched
}

export function describeRule(rule: CertificateOverride): string {
  return [
    rule.id
      ? `id="${rule.id}"`
      : '',
    rule.domain
      ? `domain="${rule.domain}"`
      : '',
  ].filter(Boolean).join(' ')
}

export function mergeHooks(...lists: Array<string[] | undefined>): string[] {
  const merged = new Set<string>()
  for (const hook of lists.flatMap(list => list ?? [])) {
    if (hook.trim()) {
      merged.add(hook.trim())
    }
  }
  return [...merged]
}

function resolvePath(value: string | undefined): string | undefined {
  return value
    ? path.resolve(expandHome(value))
    : undefined
}

export function hasDestinationOverride(overrides: TargetOverrides): boolean {
  return Boolean(
    overrides.installPath
    || overrides.certFile
    || overrides.keyFile
    || overrides.chainFile
    || overrides.fullchainFile,
  )
}

function isCliTarget(overrides: TargetOverrides): boolean {
  return hasDestinationOverride(overrides)
    || Boolean(overrides.group || overrides.keyMode || overrides.certMode)
}

/**
 * Builds one target. The first rule supplies the destination and permissions
 * unless overridden; hooks are merged from every rule plus `--reload-cmd`.
 */
function buildTarget(
  config: GraftConfig,
  grant: GrantIdentity,
  rules: CertificateOverride[],
  overrides: TargetOverrides,
): DeploymentTarget {
  const rule = rules[0]
  const destination = hasDestinationOverride(overrides)
    ? {
        install_path: overrides.installPath,
        cert_file: overrides.certFile,
        key_file: overrides.keyFile,
        chain_file: overrides.chainFile,
        fullchain_file: overrides.fullchainFile,
      }
    : rule

  const explicit: TargetFiles = {
    key: resolvePath(destination?.key_file),
    cert: resolvePath(destination?.cert_file),
    chain: resolvePath(destination?.chain_file),
    fullchain: resolvePath(destination?.fullchain_file),
  }
  const explicitPaths = Object.values(explicit).filter((file): file is string => Boolean(file))
  const requestedDir = resolvePath(destination?.install_path)

  let installDir: string | null = null
  let files = explicit
  if (explicitPaths.length === 0) {
    installDir = requestedDir
      ?? path.join(path.resolve(expandHome(config.defaults.cert_dir)), sanitizeCommonName(grant.commonName))
    files = {
      key: path.join(installDir, 'privkey.pem'),
      cert: path.join(installDir, 'cert.pem'),
      chain: path.join(installDir, 'chain.pem'),
      fullchain: path.join(installDir, 'fullchain.pem'),
    }
  }
  else if (new Set(explicitPaths).size !== explicitPaths.length) {
    throw new Error(`Certificate ${grant.certificateId}: each *_file must be a different path`)
  }

  const group = overrides.group ?? rule?.group ?? config.defaults.group
  const privateKeyMode = overrides.keyMode
    ?? rule?.private_key_mode
    ?? (group !== undefined
      ? '0640'
      : config.defaults.private_key_mode)
  const certMode = overrides.certMode ?? rule?.cert_mode ?? config.defaults.cert_mode

  const key = sha256Hex(JSON.stringify([
    installDir,
    files.key,
    files.cert,
    files.chain,
    files.fullchain,
    group,
    parseOctalMode(privateKeyMode),
    parseOctalMode(certMode),
  ])).slice(0, 16)

  return {
    key,
    certDir: path.resolve(expandHome(config.defaults.cert_dir)),
    installDir,
    installPath: installDir ?? requestedDir ?? path.dirname(explicitPaths[0]!),
    files,
    group,
    privateKeyMode,
    certMode,
    reloadHooks: mergeHooks(...rules.map(entry => entry.reload_hooks), overrides.reloadCmd),
    source: isCliTarget(overrides)
      ? 'cli'
      : 'config',
  }
}

function markConflicts(targets: Map<string, DeploymentTarget[]>): void {
  const writers = new Map<string, Array<{ certId: string, target: DeploymentTarget }>>()
  for (const [certId, list] of targets) {
    for (const target of list) {
      for (const file of Object.values(target.files)) {
        if (file) {
          writers.set(file, [
            ...writers.get(file) ?? [],
            { certId, target },
          ])
        }
      }
    }
  }
  for (const [file, entries] of writers) {
    if (entries.length < 2) {
      continue
    }
    const certIds = [
      ...new Set(entries.map(entry => entry.certId)),
    ].join(', ')
    for (const { target } of entries) {
      target.conflict = `Conflicting [[certificates]] rules write ${file} (certificates: ${certIds})`
    }
  }
}

/**
 * Plans where each grant is deployed. Every matching [[certificates]] rule is a
 * separate target; a grant without rules goes to `defaults.cert_dir`.
 * Destination flags replace the rule destinations with a single target, and are
 * planned for `selected` only. Rules always match against every grant, so that
 * selection does not change which certificate a rule prefers.
 */
export function planTargets(
  config: GraftConfig,
  grants: GrantIdentity[],
  overrides: TargetOverrides = {},
  selected: GrantIdentity[] = grants,
): TargetPlan {
  const rulesByCert = new Map<string, CertificateOverride[]>()
  const unmatchedRules: CertificateOverride[] = []
  for (const rule of config.certificates ?? []) {
    const matched = matchGrants(grants, rule)
    if (matched.length === 0) {
      unmatchedRules.push(rule)
    }
    for (const grant of matched) {
      rulesByCert.set(grant.certificateId, [
        ...rulesByCert.get(grant.certificateId) ?? [],
        rule,
      ])
    }
  }

  const targets = new Map<string, DeploymentTarget[]>()
  for (const grant of hasDestinationOverride(overrides)
    ? selected
    : grants) {
    const rules = rulesByCert.get(grant.certificateId) ?? []
    const groups = hasDestinationOverride(overrides) || rules.length === 0
      ? [rules]
      : rules.map(rule => [rule])
    const unique = new Map<string, DeploymentTarget>()
    for (const group of groups) {
      const target = buildTarget(config, grant, group, overrides)
      const same = unique.get(target.key)
      if (same) {
        same.reloadHooks = mergeHooks(same.reloadHooks, target.reloadHooks)
      }
      else {
        unique.set(target.key, target)
      }
    }
    targets.set(grant.certificateId, [
      ...unique.values(),
    ])
  }

  markConflicts(targets)
  return { targets, unmatchedRules }
}
