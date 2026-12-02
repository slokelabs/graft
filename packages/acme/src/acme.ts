import type { IssuerKind, KeyType } from '@graft/contract'
import type { createDnsProvider } from './dns'
import type { createHttp01Store } from './http01'
import type { IssuedCertificate } from './types'
import { createHash } from 'node:crypto'
import * as acme from 'acme-client'
import { normalizeCertificateIdentities, parseIssuedCertificate } from './x509'

export function getAcmeDirectoryUrl(
  kind: IssuerKind,
  customUrl?: string | null,
): string | null {
  switch (kind) {
    case 'letsencrypt_prod':
      return acme.directory.letsencrypt.production
    case 'letsencrypt_staging':
      return acme.directory.letsencrypt.staging
    case 'zerossl':
      return acme.directory.zerossl.production
    case 'custom_acme': {
      const trimmed = customUrl?.trim()
      return trimmed && trimmed.length > 0
        ? trimmed
        : null
    }
    case 'local_ca':
      return null
  }
}

function computeJwkThumbprint(keyPem: Buffer | string): string {
  const jwk = acme.crypto.getJwk(keyPem)
  const canonical
    = 'crv' in jwk
      ? {
          crv: jwk.crv,
          kty: jwk.kty,
          x: jwk.x,
          y: jwk.y,
        }
      : { e: jwk.e, kty: jwk.kty, n: jwk.n }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('base64url')
}

async function createLeafPrivateKey(keyType: KeyType): Promise<Buffer> {
  switch (keyType) {
    case 'ec-p256':
      return acme.crypto.createPrivateEcdsaKey('P-256')
    case 'ec-p384':
      return acme.crypto.createPrivateEcdsaKey('P-384')
    case 'rsa-2048':
      return acme.crypto.createPrivateRsaKey(2048)
    case 'rsa-4096':
      return acme.crypto.createPrivateRsaKey(4096)
  }
}

export async function registerAcmeAccount(opts: {
  directoryUrl: string
  email?: string
  eabKid?: string
  eabHmacKey?: string
}): Promise<{ accountUrl: string, privateKeyPem: string, keyThumbprint: string }> {
  const accountKey = await acme.crypto.createPrivateEcdsaKey('P-256')

  const clientOpts: acme.ClientOptions = {
    directoryUrl: opts.directoryUrl,
    accountKey,
  }
  if (opts.eabKid && opts.eabHmacKey) {
    clientOpts.externalAccountBinding = {
      kid: opts.eabKid,
      hmacKey: opts.eabHmacKey,
    }
  }

  const client = new acme.Client(clientOpts)
  await client.createAccount({
    termsOfServiceAgreed: true,
    ...(opts.email
      ? {
          contact: [`mailto:${opts.email}`],
        }
      : {}),
  })

  const accountUrl = client.getAccountUrl()
  const keyThumbprint = computeJwkThumbprint(accountKey)

  return {
    accountUrl,
    privateKeyPem: accountKey.toString('utf8'),
    keyThumbprint,
  }
}

export async function issueWithAcme(opts: {
  directoryUrl: string
  accountUrl?: string | null
  accountKeyPem: string
  email?: string | null
  eabKid?: string | null
  eabHmacKey?: string | null
  commonName: string
  subjectAltNames: string[]
  keyType: KeyType
  challengeType: 'dns-01' | 'http-01'
  dnsProvider?: ReturnType<typeof createDnsProvider>
  http01Store?: ReturnType<typeof createHttp01Store>
}): Promise<IssuedCertificate> {
  if (opts.challengeType === 'dns-01' && !opts.dnsProvider) {
    throw new Error('dnsProvider is required when issuing ACME certificates with dns-01')
  }
  if (opts.challengeType === 'http-01' && !opts.http01Store) {
    throw new Error('http01Store is required when issuing ACME certificates with http-01')
  }

  const leafKeyBuf = await createLeafPrivateKey(opts.keyType)
  const identities = normalizeCertificateIdentities(opts.commonName, opts.subjectAltNames)
  const commonName = identities.commonName
  const altNames = identities.subjectAltNames

  const [privateKeyBuf, csrBuf] = await acme.crypto.createCsr(
    {
      commonName,
      altNames,
    },
    leafKeyBuf,
  )

  const clientOpts: acme.ClientOptions = {
    directoryUrl: opts.directoryUrl,
    accountKey: opts.accountKeyPem,
  }
  if (opts.accountUrl) {
    clientOpts.accountUrl = opts.accountUrl
  }
  if (opts.eabKid && opts.eabHmacKey) {
    clientOpts.externalAccountBinding = {
      kid: opts.eabKid,
      hmacKey: opts.eabHmacKey,
    }
  }

  const client = new acme.Client(clientOpts)

  const fullchainPem = await client.auto({
    csr: csrBuf,
    email: opts.email ?? undefined,
    termsOfServiceAgreed: true,
    challengePriority: [opts.challengeType],
    challengeCreateFn: async (authz, challenge, keyAuthorization) => {
      if (challenge.type === 'dns-01') {
        if (!opts.dnsProvider) {
          throw new Error('Missing dnsProvider for dns-01 challenge')
        }
        await opts.dnsProvider.present(authz.identifier.value, keyAuthorization)
      }
      else if (challenge.type === 'http-01') {
        if (!opts.http01Store) {
          throw new Error('Missing http01Store for http-01 challenge')
        }
        opts.http01Store.set(challenge.token, keyAuthorization)
      }
      else {
        throw new Error(`Unsupported ACME challenge type: ${String((challenge as { type: string }).type)}`)
      }
    },
    challengeRemoveFn: async (authz, challenge, keyAuthorization) => {
      if (challenge.type === 'dns-01' && opts.dnsProvider) {
        await opts.dnsProvider.cleanup(authz.identifier.value, keyAuthorization)
      }
      else if (challenge.type === 'http-01' && opts.http01Store) {
        opts.http01Store.delete(challenge.token)
      }
    },
  })

  return parseIssuedCertificate(fullchainPem, privateKeyBuf.toString('utf8'))
}

export async function revokeWithAcme(opts: {
  directoryUrl: string
  accountUrl?: string | null
  accountKeyPem: string
  certPem: string
  reason?: number
}): Promise<void> {
  const clientOpts: acme.ClientOptions = {
    directoryUrl: opts.directoryUrl,
    accountKey: opts.accountKeyPem,
  }
  if (opts.accountUrl) {
    clientOpts.accountUrl = opts.accountUrl
  }

  const client = new acme.Client(clientOpts)
  await client.revokeCertificate(
    opts.certPem,
    opts.reason !== undefined
      ? { reason: opts.reason }
      : undefined,
  )
}
