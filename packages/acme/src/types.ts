import type { ChainLink } from '@graft/contract'

export interface GeneratedCa {
  certPem: string
  privateKeyPem: string
  fingerprintSha256: string
  notBefore: number
  notAfter: number
  serial: string
}

export interface IssuedCertificate {
  certPem: string
  chainPem: string
  fullchainPem: string
  privateKeyPem: string
  serial: string
  issuerCn: string
  fingerprintSha256: string
  notBefore: number
  notAfter: number
  chain: ChainLink[]
}

export interface Http01Store {
  set: (token: string, keyAuth: string) => void
  get: (token: string) => string | undefined
  delete: (token: string) => void
}

export interface DnsProviderTestStep {
  name: string
  ok: boolean
  detail: string
}

export interface DnsProviderTestResult {
  ok: boolean
  steps: DnsProviderTestStep[]
}

export interface DnsProvider {
  present: (domain: string, txtValue: string) => Promise<void>
  cleanup: (domain: string, txtValue: string) => Promise<void>
  test: (zones: string[]) => Promise<DnsProviderTestResult>
}
