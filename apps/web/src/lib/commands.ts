// Shell snippets shown to operators. Every string here must be valid shell as written.

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, `'\\''`)}'`
}

const trimUrl = (url: string) => url.replace(/\/+$/, '')

/** Run on an enrolled host to fetch and deploy every granted certificate. */
export const PULL_COMMAND = 'graft pull'

/** Raw agent API request for one certificate, for hosts scripting their own pull. */
export function bundleRequestCommand(publicUrl: string, certificateId: string): string {
  const url = `${trimUrl(publicUrl)}/api/v1/agent/certificates/${certificateId}/bundle`
  return [
    'curl -fsS \\',
    '  -H "Authorization: Bearer $GRAFT_HOST_TOKEN" \\',
    `  ${shellQuote(url)}`,
  ].join('\n')
}

export function shellEnrollCommand(publicUrl: string, token: string): string {
  const script = shellQuote(`${trimUrl(publicUrl)}/install.sh`)
  return `curl -fsSL ${script} \\\n  | GRAFT_ENROLL_TOKEN=${shellQuote(token)} sh`
}

/** Graft publishes no image, so the name can be overridden with GRAFT_CLI_IMAGE. */
export function dockerEnrollCommand(publicUrl: string, token: string): string {
  return [
    'docker run --rm \\',
    '  -v /etc/graft:/etc/graft \\',
    // eslint-disable-next-line no-template-curly-in-string
    '  "${GRAFT_CLI_IMAGE:-graft-cli}" enroll \\',
    `  --server ${shellQuote(trimUrl(publicUrl))} \\`,
    `  --token ${shellQuote(token)} \\`,
    '  --config /etc/graft/graft.toml \\',
    '  --data-dir /etc/graft/state \\',
    '  --cert-dir /etc/graft/certs',
  ].join('\n')
}

export function systemdEnrollCommand(publicUrl: string, token: string): string {
  const script = shellQuote(`${trimUrl(publicUrl)}/install.sh`)
  return `curl -fsSL ${script} \\\n  | sudo env GRAFT_ENROLL_TOKEN=${shellQuote(token)} sh`
}

export const SYSTEMD_TIMER_COMMAND = [
  'sudo graft install systemd --write',
  'sudo systemctl daemon-reload',
  'sudo systemctl enable --now graft.timer',
].join('\n')

export function manualDownloadCommand(publicUrl: string): string {
  return `curl -fsSL ${shellQuote(`${trimUrl(publicUrl)}/install.sh`)} -o graft-install.sh`
}

export function manualVerifyCommand(sha256: string): string {
  return `echo '${sha256}  graft-install.sh' | sha256sum -c -`
}

export const MANUAL_INSPECT_COMMAND = 'less graft-install.sh'

export function manualRunCommand(publicUrl: string, token: string): string {
  return [
    `GRAFT_SERVER=${shellQuote(trimUrl(publicUrl))} \\`,
    `  GRAFT_ENROLL_TOKEN=${shellQuote(token)} \\`,
    '  sh graft-install.sh',
  ].join('\n')
}

export type TrustPlatform = 'debian' | 'fedora' | 'macos' | 'windows'

export const trustFileName = (issuerId: string) => `graft-root-${issuerId}.pem`

/** The root download requires an admin session, so these start from the saved file. */
export function trustCommands(issuerId: string): Record<TrustPlatform, string> {
  const file = trustFileName(issuerId)
  return {
    debian: [
      `sudo cp ${file} /usr/local/share/ca-certificates/${file.replace(/\.pem$/, '.crt')}`,
      'sudo update-ca-certificates',
    ].join('\n'),
    fedora: [
      `sudo cp ${file} /etc/pki/ca-trust/source/anchors/${file}`,
      'sudo update-ca-trust',
    ].join('\n'),
    macos: `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ${file}`,
    windows: `certutil -addstore -f Root ${file}`,
  }
}
