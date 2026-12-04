import type { AppContext } from '../context'
import { GRAFT_VERSION } from '@graft/contract'
import { Hono } from 'hono'
import { settingsRepo } from '../repo'

/** Quote a value as a single POSIX shell word. */
function shellLiteral(value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

/** Quote a value as a PowerShell verbatim string, including curly quote forms. */
function powershellLiteral(value: string): string {
  return `'${value.replace(/['‘’‚‛]/g, '$&$&')}'`
}

function installScript(ctx: AppContext): string {
  const publicUrl = settingsRepo.get(ctx.db).publicUrl
  // The body runs inside main() so a truncated `curl | sh` download does nothing.
  return `#!/bin/sh
# Graft agent bootstrap script
# Installs the graft CLI if needed and enrolls this machine with Graft.
#
# Environment:
#   GRAFT_ENROLL_TOKEN  enrollment token (required)
#   GRAFT_SERVER        server URL
#   GRAFT_VERSION       release tag to install (default: latest)
#   GRAFT_REPO          GitHub repository (default: slokelabs/graft)
#   GRAFT_RELEASE_URL   custom release base URL (overrides GitHub Releases)
#   GRAFT_INSTALL_DIR   install directory
set -eu

DEFAULT_SERVER=${shellLiteral(publicUrl)}
TMP_DIR=""

fail() {
  echo "error: $*" >&2
  exit 1
}

cleanup() {
  if [ -n "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}

detect_asset() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "unsupported operating system: $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "unsupported architecture: $(uname -m)" ;;
  esac
  libc=""
  if [ "$os" = linux ]; then
    # musl's ldd exits non-zero for --version, so only its output matters.
    ldd_output="$(ldd --version 2>&1 || true)"
    case "$ldd_output" in
      *musl*) libc="-musl" ;;
      *GLIBC* | *"GNU libc"*) ;;
      *)
        for loader in /lib/ld-musl-*; do
          if [ -e "$loader" ]; then
            libc="-musl"
          fi
        done
        ;;
    esac
  fi
  ASSET="graft-$os-$arch$libc"
}

download() {
  curl -fsSL --retry 3 -o "$2" "$1" || fail "failed to download $1"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  else
    fail "sha256sum or shasum is required to verify the download"
  fi
}

install_graft() {
  command -v curl >/dev/null 2>&1 || fail "curl is required"
  detect_asset

  version="\${GRAFT_VERSION:-latest}"
  repo="\${GRAFT_REPO:-slokelabs/graft}"
  release_url="\${GRAFT_RELEASE_URL:-}"
  if [ -n "$release_url" ]; then
    base_url="\${release_url%/}"
  elif [ "$version" = latest ]; then
    base_url="https://github.com/$repo/releases/latest/download"
  else
    base_url="https://github.com/$repo/releases/download/$version"
  fi

  install_dir="\${GRAFT_INSTALL_DIR:-}"
  if [ -z "$install_dir" ]; then
    if [ "$(id -u)" = 0 ] || [ -w /usr/local/bin ]; then
      install_dir=/usr/local/bin
    else
      [ -n "\${HOME:-}" ] || fail "HOME is not set; set GRAFT_INSTALL_DIR"
      install_dir="$HOME/.local/bin"
    fi
  fi

  if [ "$libc" = "-musl" ] && [ ! -e /usr/lib/libstdc++.so.6 ] && [ ! -e /lib/libstdc++.so.6 ]; then
    if command -v apk >/dev/null 2>&1; then
      fail "musl binary requires libstdc++; install it with: apk add --no-cache libstdc++"
    fi
    fail "musl binary requires libstdc++.so.6"
  fi

  TMP_DIR="$(mktemp -d)"
  echo "Downloading $ASSET ($version) from $repo"
  download "$base_url/$ASSET" "$TMP_DIR/$ASSET"
  download "$base_url/SHA256SUMS" "$TMP_DIR/SHA256SUMS"

  expected="$(awk -v name="$ASSET" '$2 == name || $2 == "*" name { print $1; exit }' "$TMP_DIR/SHA256SUMS")"
  [ -n "$expected" ] || fail "SHA256SUMS has no entry for $ASSET"
  actual="$(sha256_of "$TMP_DIR/$ASSET")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for $ASSET"

  mkdir -p "$install_dir"
  stage_bin="$install_dir/.graft.tmp.$$"
  cp "$TMP_DIR/$ASSET" "$stage_bin"
  chmod 0755 "$stage_bin"
  mv -f "$stage_bin" "$install_dir/graft"
  GRAFT_BIN="$install_dir/graft"
  echo "Installed graft to $GRAFT_BIN"
  case ":$PATH:" in
    *":$install_dir:"*) ;;
    *) echo "note: add $install_dir to your PATH" >&2 ;;
  esac
}

main() {
  server="\${GRAFT_SERVER:-$DEFAULT_SERVER}"
  token="\${GRAFT_ENROLL_TOKEN:-}"

  if [ -z "$token" ]; then
    echo "error: GRAFT_ENROLL_TOKEN is not set" >&2
    echo "usage: GRAFT_ENROLL_TOKEN=gft_enr_... sh install.sh" >&2
    exit 1
  fi

  if command -v graft >/dev/null 2>&1; then
    GRAFT_BIN=graft
  else
    trap cleanup EXIT
    trap 'exit 1' HUP INT TERM
    install_graft
  fi

  export GRAFT_ENROLL_TOKEN="$token"
  "$GRAFT_BIN" enroll --server "$server"

  echo "Graft agent enrolled with $server"
}

main
`
}

function powershellInstallScript(ctx: AppContext): string {
  const publicUrl = settingsRepo.get(ctx.db).publicUrl
  // Errors are thrown rather than using `exit`, which would close an `iex` session.
  return `# Graft agent bootstrap script for Windows
# Installs the graft CLI if needed and enrolls this machine with Graft.
#
# Environment:
#   GRAFT_ENROLL_TOKEN  enrollment token (required)
#   GRAFT_SERVER        server URL
#   GRAFT_VERSION       release tag to install (default: latest)
#   GRAFT_REPO          GitHub repository (default: slokelabs/graft)
#   GRAFT_RELEASE_URL   custom release base URL (overrides GitHub Releases)
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  $server = if ($env:GRAFT_SERVER) { $env:GRAFT_SERVER } else { ${powershellLiteral(publicUrl)} }
  $token = $env:GRAFT_ENROLL_TOKEN
  if (-not $token) {
    throw 'GRAFT_ENROLL_TOKEN is not set'
  }

  $command = Get-Command graft.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($command) {
    $graft = $command.Source
  }
  else {
    if (-not [Environment]::Is64BitOperatingSystem) {
      throw 'unsupported architecture: a 64-bit version of Windows is required'
    }
    # Windows PowerShell 5.1 may not enable TLS 1.2 by default.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $version = if ($env:GRAFT_VERSION) { $env:GRAFT_VERSION } else { 'latest' }
    $repo = if ($env:GRAFT_REPO) { $env:GRAFT_REPO } else { 'slokelabs/graft' }
    $baseUrl = if ($env:GRAFT_RELEASE_URL) {
      $env:GRAFT_RELEASE_URL.TrimEnd('/')
    }
    elseif ($version -eq 'latest') {
      "https://github.com/$repo/releases/latest/download"
    }
    else {
      "https://github.com/$repo/releases/download/$version"
    }
    $asset = 'graft-windows-x64.exe'
    $tempDir = Join-Path ([IO.Path]::GetTempPath()) ('graft-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempDir | Out-Null
    try {
      $download = Join-Path $tempDir $asset
      $sums = Join-Path $tempDir 'SHA256SUMS'
      Write-Host "Downloading $asset ($version) from $repo"
      Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$asset" -OutFile $download
      Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHA256SUMS" -OutFile $sums

      $expected = $null
      foreach ($line in Get-Content -Path $sums) {
        $parts = $line.Trim() -split '\\s+'
        if ($parts.Count -ge 2 -and $parts[1].TrimStart('*') -eq $asset) {
          $expected = $parts[0]
          break
        }
      }
      if (-not $expected) {
        throw "SHA256SUMS has no entry for $asset"
      }
      $actual = (Get-FileHash -Algorithm SHA256 -Path $download).Hash
      if ($actual -ne $expected) {
        throw "checksum mismatch for $asset"
      }

      $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
      $installDir = if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Join-Path $env:ProgramFiles 'Graft'
      }
      else {
        Join-Path $env:LOCALAPPDATA 'Graft\\bin'
      }
      New-Item -ItemType Directory -Path $installDir -Force | Out-Null
      $graft = Join-Path $installDir 'graft.exe'
      Copy-Item -Path $download -Destination $graft -Force
      Write-Host "Installed graft to $graft"
      Write-Host "note: add $installDir to your PATH"
    }
    finally {
      Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  $env:GRAFT_ENROLL_TOKEN = $token
  & $graft enroll --server $server
  if ($LASTEXITCODE -ne 0) {
    throw "graft enroll failed with exit code $LASTEXITCODE"
  }

  Write-Host "Graft agent enrolled with $server"
}
`
}

export function publicRoutes(ctx: AppContext): Hono {
  const app = new Hono()

  app.get('/health', c => c.json({ ok: true, version: GRAFT_VERSION }))

  app.get('/.well-known/acme-challenge/:token', (c) => {
    const token = c.req.param('token')
    const keyAuth = ctx.http01Store.get(token)
    if (keyAuth === undefined) {
      return c.json({
        error: { code: 'NOT_FOUND', message: 'Unknown challenge token' },
      }, 404)
    }
    return c.body(keyAuth, 200, { 'content-type': 'text/plain' })
  })

  app.get('/install.sh', (c) => {
    return c.body(installScript(ctx), 200, { 'content-type': 'text/x-shellscript' })
  })

  app.get('/install.ps1', (c) => {
    return c.body(powershellInstallScript(ctx), 200, { 'content-type': 'text/plain; charset=utf-8' })
  })

  return app
}
