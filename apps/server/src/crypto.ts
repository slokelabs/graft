import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const IV_BYTES = 12

export type SecretKey = Uint8Array

/**
 * Encrypt a secret string with AES-256-GCM using the provided 32-byte key.
 * Output format: `v1:<iv_b64>:<tag_b64>:<ct_b64>`.
 */
export function encryptSecret(key: SecretKey, plaintext: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`
}

/**
 * Decrypt a `v1:`-prefixed AES-256-GCM blob.
 * Throws if the blob is malformed or the authentication tag is invalid.
 */
export function decryptSecret(key: SecretKey, blob: string): string {
  const parts = blob.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted secret format')
  }
  try {
    const iv = Buffer.from(parts[1]!, 'base64')
    const tag = Buffer.from(parts[2]!, 'base64')
    const ct = Buffer.from(parts[3]!, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([
      decipher.update(ct),
      decipher.final(),
    ]).toString('utf8')
  }
  catch (err) {
    throw new Error('Failed to decrypt secret', { cause: err })
  }
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export function sha256Base64url(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('base64url')
}

export function randomTokenBytes(nBytes = 32): string {
  return randomBytes(nBytes).toString('base64url')
}

/** Generate a random hex string (used for the auto-generated master key file). */
export function randomHexBytes(nBytes = 32): string {
  return randomBytes(nBytes).toString('hex')
}

/**
 * SHA-256 checksum of a PEM/plaintext file's contents, encoded as hex.
 * Used for the `checksums` object in agent bundle responses.
 */
export function fileChecksum(content: string): string {
  return sha256Hex(content)
}
