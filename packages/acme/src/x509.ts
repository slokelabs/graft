import type { ChainLink, KeyType } from '@graft/contract'
import type { GeneratedCa, IssuedCertificate } from './types'
import { isIP } from 'node:net'
import { withX509V3, x509 } from './x509-di'

x509.cryptoProvider.set(globalThis.crypto)

const MS_PER_DAY = 86_400_000
const PEM_CERT_REGEX = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g

function normalizePem(pem: string): string {
  return `${pem.replace(/\r\n/g, '\n').trim()}\n`
}

function bufferToHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array
    ? buf
    : new Uint8Array(buf)
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

function randomPositiveSerialHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength)
  globalThis.crypto.getRandomValues(bytes)
  // Ensure MSB is 0 (positive ASN.1 INTEGER) and non-zero (avoids leading-zero stripping)
  bytes[0] = (bytes[0]! & 0x7F) | 0x01
  return bufferToHex(bytes)
}

async function computeFingerprintSha256(cert: x509.X509Certificate): Promise<string> {
  const digest = await cert.getThumbprint('SHA-256')
  return `sha256:${bufferToHex(digest)}`
}

async function exportPkcs8Pem(privateKey: CryptoKey): Promise<string> {
  const pkcs8 = await globalThis.crypto.subtle.exportKey('pkcs8', privateKey)
  return normalizePem(x509.PemConverter.encode(pkcs8, 'PRIVATE KEY'))
}

function getKeyGenAlgorithm(keyType: KeyType): EcKeyGenParams | RsaHashedKeyGenParams {
  switch (keyType) {
    case 'ec-p256':
      return { name: 'ECDSA', namedCurve: 'P-256' }
    case 'ec-p384':
      return { name: 'ECDSA', namedCurve: 'P-384' }
    case 'rsa-2048':
      return {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      }
    case 'rsa-4096':
      return {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 4096,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      }
  }
}

function getCaSigningAlgorithms(caCert: x509.X509Certificate): {
  importAlgorithm: EcKeyImportParams | RsaHashedImportParams
  signingAlgorithm: EcdsaParams | Algorithm
} {
  const alg = caCert.publicKey.algorithm as Algorithm & {
    namedCurve?: string
  }
  const upperName = alg.name.toUpperCase()
  if (upperName.includes('EC')) {
    const namedCurve = alg.namedCurve ?? 'P-256'
    const hash = namedCurve === 'P-384'
      ? 'SHA-384'
      : namedCurve === 'P-521'
        ? 'SHA-512'
        : 'SHA-256'
    return {
      importAlgorithm: { name: 'ECDSA', namedCurve },
      signingAlgorithm: { name: 'ECDSA', hash },
    }
  }
  return {
    importAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as Algorithm,
  }
}

function formatKeyAlgorithm(publicKey: x509.PublicKey): string {
  const alg = publicKey.algorithm as Algorithm & {
    namedCurve?: string
    modulusLength?: number
  }
  const upperName = alg.name.toUpperCase()
  if (upperName.includes('EC')) {
    return alg.namedCurve
      ? `ECDSA ${alg.namedCurve}`
      : 'ECDSA'
  }
  if (upperName.includes('RSA')) {
    return alg.modulusLength
      ? `RSA ${alg.modulusLength}`
      : 'RSA'
  }
  return alg.name || 'UNKNOWN'
}

export function splitPemCertificates(fullchainPem: string): string[] {
  const matches = fullchainPem.match(PEM_CERT_REGEX)
  if (!matches)
    return []
  return matches.map(block => normalizePem(block))
}

function canonicalSan(raw: string): string {
  let value = raw.trim().replace(/\.+$/, '')
  if (value.startsWith('[') && value.endsWith(']') && value.length > 2)
    value = value.slice(1, -1)
  if (!value)
    return ''
  if (isIP(value) === 4)
    return value
  return value.toLowerCase()
}

/** Lowercase DNS names, drop a trailing root dot, and collapse case-only duplicates. */
export function normalizeCertificateIdentities(commonName: string, subjectAltNames: readonly string[]): {
  commonName: string
  subjectAltNames: string[]
} {
  const seen = new Set<string>()
  const altNames: string[] = []
  const push = (raw: string) => {
    const value = canonicalSan(raw)
    if (!value || seen.has(value))
      return
    seen.add(value)
    altNames.push(value)
  }
  for (const raw of subjectAltNames)
    push(raw)
  const cn = canonicalSan(commonName)
  if (cn && !seen.has(cn))
    altNames.unshift(cn)
  return { commonName: cn, subjectAltNames: altNames }
}

export function extractCommonName(name: x509.Name, fallback: string): string {
  const cn = name.getField('CN')[0]
  return cn && cn.length > 0
    ? cn
    : fallback
}

export async function generateLocalCa(opts: {
  commonName: string
  validityDays?: number
}): Promise<GeneratedCa> {
  return withX509V3(async () => generateLocalCaWithin(opts))
}

async function generateLocalCaWithin(opts: {
  commonName: string
  validityDays?: number
}): Promise<GeneratedCa> {
  const validityDays = opts.validityDays ?? 3650
  const algorithm: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' }
  const signingAlgorithm: EcdsaParams = { name: 'ECDSA', hash: 'SHA-256' }

  const keys = (await globalThis.crypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair

  const notBefore = new Date(Math.floor(Date.now() / 1000) * 1000)
  const notAfter = new Date(notBefore.getTime() + validityDays * MS_PER_DAY)
  const serialNumber = randomPositiveSerialHex()

  const extensions: x509.Extension[] = [
    new x509.BasicConstraintsExtension(true, 1, true),
    new x509.KeyUsagesExtension(
      x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
      true,
    ),
    await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
  ]

  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber,
    name: [
      {
        CN: [opts.commonName],
      },
    ],
    notBefore,
    notAfter,
    signingAlgorithm,
    keys,
    extensions,
  })

  const certPem = normalizePem(cert.toString('pem'))
  const privateKeyPem = await exportPkcs8Pem(keys.privateKey)
  const fingerprintSha256 = await computeFingerprintSha256(cert)

  return {
    certPem,
    privateKeyPem,
    fingerprintSha256,
    notBefore: cert.notBefore.getTime(),
    notAfter: cert.notAfter.getTime(),
    serial: cert.serialNumber.toLowerCase(),
  }
}

export async function issueWithLocalCa(opts: {
  caCertPem: string
  caPrivateKeyPem: string
  commonName: string
  subjectAltNames: string[]
  keyType: KeyType
  validityDays: number
}): Promise<IssuedCertificate> {
  return withX509V3(async () => issueWithLocalCaWithin(opts))
}

async function issueWithLocalCaWithin(opts: {
  caCertPem: string
  caPrivateKeyPem: string
  commonName: string
  subjectAltNames: string[]
  keyType: KeyType
  validityDays: number
}): Promise<IssuedCertificate> {
  const caCert = new x509.X509Certificate(opts.caCertPem)
  const { importAlgorithm, signingAlgorithm } = getCaSigningAlgorithms(caCert)

  const caKeyDer = x509.PemConverter.decodeFirst(opts.caPrivateKeyPem)
  const caPrivateKey = await globalThis.crypto.subtle.importKey(
    'pkcs8',
    caKeyDer,
    importAlgorithm,
    false,
    ['sign'],
  )

  const leafKeys = (await globalThis.crypto.subtle.generateKey(
    getKeyGenAlgorithm(opts.keyType),
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair

  const identities = normalizeCertificateIdentities(opts.commonName, opts.subjectAltNames)
  const normalizedCn = identities.commonName
  const sanList = identities.subjectAltNames

  const sanEntries = sanList.map(value => ({
    type: (isIP(value) !== 0
      ? 'ip'
      : 'dns') as 'ip' | 'dns',
    value,
  }))

  const notBefore = new Date(Math.floor(Date.now() / 1000) * 1000)
  const notAfter = new Date(notBefore.getTime() + opts.validityDays * MS_PER_DAY)
  const serialNumber = randomPositiveSerialHex()

  const extensions: x509.Extension[] = [
    new x509.SubjectAlternativeNameExtension(sanEntries),
    new x509.BasicConstraintsExtension(false),
    new x509.KeyUsagesExtension(
      x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment,
    ),
    new x509.ExtendedKeyUsageExtension([
      x509.ExtendedKeyUsage.serverAuth,
      x509.ExtendedKeyUsage.clientAuth,
    ]),
    await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey),
    await x509.SubjectKeyIdentifierExtension.create(leafKeys.publicKey),
  ]

  const leafCert = await x509.X509CertificateGenerator.create({
    serialNumber,
    subject: [
      {
        CN: [normalizedCn],
      },
    ],
    issuer: caCert.subjectName,
    notBefore,
    notAfter,
    signingAlgorithm,
    publicKey: leafKeys.publicKey,
    signingKey: caPrivateKey,
    extensions,
  })

  const certPem = normalizePem(leafCert.toString('pem'))
  const chainPem = normalizePem(caCert.toString('pem'))
  const fullchainPem = `${certPem}${chainPem}`
  const privateKeyPem = await exportPkcs8Pem(leafKeys.privateKey)
  const chain = await parseCertChain(fullchainPem)
  const fingerprintSha256 = await computeFingerprintSha256(leafCert)
  const issuerCn = extractCommonName(caCert.subjectName, caCert.subject)

  return {
    certPem,
    chainPem,
    fullchainPem,
    privateKeyPem,
    serial: leafCert.serialNumber.toLowerCase(),
    issuerCn,
    fingerprintSha256,
    notBefore: leafCert.notBefore.getTime(),
    notAfter: leafCert.notAfter.getTime(),
    chain,
  }
}

export async function parseCertChain(fullchainPem: string): Promise<ChainLink[]> {
  return withX509V3(async () => parseCertChainWithin(fullchainPem))
}

async function parseCertChainWithin(fullchainPem: string): Promise<ChainLink[]> {
  const pemBlocks = splitPemCertificates(fullchainPem)
  if (pemBlocks.length === 0) {
    if (fullchainPem.trim().length > 0) {
      throw new Error('Certificate chain did not contain any PEM certificates')
    }
    return []
  }
  const links: ChainLink[] = []

  for (const pemBlock of pemBlocks) {
    const cert = new x509.X509Certificate(pemBlock)
    const bc = cert.getExtension(x509.BasicConstraintsExtension)
    let selfSigned = false
    try {
      selfSigned = await cert.isSelfSigned()
    }
    catch {
      selfSigned = cert.subject === cert.issuer
    }

    // Role follows the certificate, not its position, so a reversed PEM
    // (CA then leaf) is still labeled root/leaf and the issuer link can be
    // checked by the caller.
    let role: ChainLink['role']
    if (bc?.ca === true && selfSigned)
      role = 'root'
    else if (bc?.ca === true)
      role = 'intermediate'
    else
      role = 'leaf'

    const fingerprintSha256 = await computeFingerprintSha256(cert)

    links.push({
      role,
      subject: cert.subject,
      issuer: cert.issuer,
      serial: cert.serialNumber.toLowerCase(),
      notBefore: cert.notBefore.getTime(),
      notAfter: cert.notAfter.getTime(),
      keyAlgorithm: formatKeyAlgorithm(cert.publicKey),
      fingerprintSha256,
      certPem: normalizePem(cert.toString('pem')),
    })
  }

  return links
}

export async function parseIssuedCertificate(
  fullchainPem: string,
  privateKeyPem: string,
): Promise<IssuedCertificate> {
  return withX509V3(async () => parseIssuedCertificateWithin(fullchainPem, privateKeyPem))
}

async function parseIssuedCertificateWithin(
  fullchainPem: string,
  privateKeyPem: string,
): Promise<IssuedCertificate> {
  const pemBlocks = splitPemCertificates(fullchainPem)
  if (pemBlocks.length === 0) {
    throw new Error('Issued certificate chain did not contain any PEM certificates')
  }

  const leafPem = pemBlocks[0]!
  const restPems = pemBlocks.slice(1)
  const chainPem = restPems.join('')
  const normalizedFullchain = pemBlocks.join('')

  const leafCert = new x509.X509Certificate(leafPem)
  const chain = await parseCertChain(normalizedFullchain)
  const fingerprintSha256 = await computeFingerprintSha256(leafCert)
  const issuerCn = extractCommonName(leafCert.issuerName, leafCert.issuer)

  return {
    certPem: leafPem,
    chainPem,
    fullchainPem: normalizedFullchain,
    privateKeyPem: normalizePem(privateKeyPem),
    serial: leafCert.serialNumber.toLowerCase(),
    issuerCn,
    fingerprintSha256,
    notBefore: leafCert.notBefore.getTime(),
    notAfter: leafCert.notAfter.getTime(),
    chain,
  }
}
