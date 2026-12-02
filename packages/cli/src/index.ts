#!/usr/bin/env bun
import type { DaemonOptions } from './commands/daemon'
import type { PullOptions } from './commands/pull'
import type { StatusOptions } from './commands/status'
import type { CliConfigOverrides } from './config'
import path from 'node:path'
import { Command } from 'commander'
import { runConfigInitCommand, runConfigShowCommand } from './commands/config'
import { runDaemonCommand } from './commands/daemon'
import { runDoctorCommand } from './commands/doctor'
import { runEnrollCommand } from './commands/enroll'
import {
  runInstallCronCommand,
  runInstallLaunchdCommand,
  runInstallSystemdCommand,
  runInstallWindowsCommand,
} from './commands/install'
import { executePull, printPullResult } from './commands/pull'
import { runRegisterCommand } from './commands/register'
import { runStatusCommand } from './commands/status'
import { AGENT_VERSION } from './version'

/** Adds the flags described by CliConfigOverrides. */
function addConfigOptions(command: Command): Command {
  return command
    .option('--config <path>', 'Path to graft config TOML file, or "-" for stdin (or set GRAFT_CONFIG)')
    .option('--server <url>', 'Server URL (or set GRAFT_SERVER); with a token, no config file is needed')
    .option('--token <token>', 'Host token, visible in process lists (or set GRAFT_TOKEN)')
    .option('--token-file <path>', 'File containing the host token (or set GRAFT_TOKEN_FILE)')
    .option('--data-dir <dir>', 'Directory for agent state files')
    .option('--cert-dir <dir>', 'Default directory for deployed certificates')
    .option('--reload-timeout <duration>', 'Reload hook timeout (e.g. 30s, 2m)')
}

export function createProgram(): Command {
  const program = new Command()

  program
    .name('graft')
    .description('Graft TLS certificate management host agent CLI')
    .version(AGENT_VERSION)

  program
    .command('enroll')
    .description('Enroll this host with a single-use enrollment token (gft_enr_...)')
    .option('--server <url>', 'Graft server base URL (or set GRAFT_SERVER)')
    .option('--token <token>', 'Single-use enrollment token (gft_enr_..., or set GRAFT_ENROLL_TOKEN)')
    .option('--config <path>', 'Path to graft config TOML file')
    .option('--cert-dir <dir>', 'Default directory for deployed certificates')
    .option('--data-dir <dir>', 'Directory for agent state files')
    .option('--token-file <path>', 'Write only the host token to this file (config and pull only with --config)')
    .option('--no-pull', 'Skip immediate certificate pull after enrollment')
    .action(async (opts: {
      server?: string
      token?: string
      config?: string
      certDir?: string
      dataDir?: string
      tokenFile?: string
      pull?: boolean
    }) => {
      const server = opts.server ?? process.env.GRAFT_SERVER
      const token = opts.token ?? process.env.GRAFT_ENROLL_TOKEN
      if (!server) {
        throw new Error('Missing server URL: pass --server <url> or set GRAFT_SERVER')
      }
      if (!token) {
        throw new Error('Missing enrollment token: pass --token <token> or set GRAFT_ENROLL_TOKEN')
      }
      await runEnrollCommand({ ...opts, server, token })
    })

  program
    .command('register')
    .description('Configure this host with an existing persistent host token (gft_hst_...)')
    .requiredOption('--server <url>', 'Graft server base URL')
    .requiredOption('--token <token>', 'Persistent host token (gft_hst_...)')
    .option('--config <path>', 'Path to graft config TOML file')
    .option('--cert-dir <dir>', 'Default directory for deployed certificates')
    .option('--data-dir <dir>', 'Directory for agent state files')
    .action(async (opts: {
      server: string
      token: string
      config?: string
      certDir?: string
      dataDir?: string
    }) => {
      await runRegisterCommand(opts)
    })

  addConfigOptions(program.command('pull'))
    .description('Pull granted certificates, deploy atomically, run local reload hooks, and report status')
    .option('--cert <id>', 'Only pull the certificate with this id')
    .option('-d, --domain <domain>', 'Only pull the certificate matching this domain')
    .option('--cert-file <path>', 'Write the leaf certificate to this file')
    .option('--key-file <path>', 'Write the private key to this file')
    .option('--chain-file <path>', 'Write the intermediate chain to this file')
    .option('--fullchain-file <path>', 'Write the full chain to this file')
    .option('--install-path <dir>', 'Write the default file set into this directory')
    .option('--group <group>', 'Group name or GID owning the deployed files (POSIX)')
    .option('--key-mode <mode>', 'Private key file mode (default 0600, or 0640 with a group)')
    .option('--cert-mode <mode>', 'Certificate file mode (default 0644)')
    .option(
      '--reload-cmd <cmd>',
      'Command to run after files are written (repeatable)',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option('--force', 'Ignore cached fingerprints and re-download all bundles')
    .option('--dry-run', 'Verify bundles without writing files, running hooks, or reporting status')
    .option('--json', 'Output machine-readable JSON summary')
    .action(async (opts: PullOptions) => {
      const result = await executePull(opts)
      printPullResult(result, Boolean(opts.json))
      if (!result.ok) {
        process.exitCode = 1
      }
    })

  addConfigOptions(program.command('daemon'))
    .description('Run pull continuously with SSE push updates and periodic fallback polling')
    .option('--interval <duration>', 'Override poll interval (e.g. 30s, 5m, 1h)')
    .option('--no-push', 'Disable outbound SSE push subscription and use polling only')
    .action(async (opts: DaemonOptions) => {
      await runDaemonCommand(opts)
    })

  addConfigOptions(program.command('status'))
    .description('Show local certificate deployment state and compare against server')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: StatusOptions) => {
      await runStatusCommand(opts)
    })

  addConfigOptions(program.command('doctor'))
    .description('Verify config, permissions, server connectivity, auth, and directory writability')
    .action(async (opts: CliConfigOverrides) => {
      await runDoctorCommand(opts)
    })

  const installCmd = program
    .command('install')
    .description('Generate scheduler configuration for systemd, cron, launchd, or Windows Task Scheduler')

  installCmd
    .command('systemd')
    .description('Generate systemd service and timer unit files')
    .option('--interval <duration>', 'Pull interval (e.g. 5m, 1h)', '5m')
    .option('--binary <path>', 'Path to graft binary', '/usr/local/bin/graft')
    .option('--config <path>', 'Path to graft config file', '/etc/graft/graft.toml')
    .option('--write', 'Write unit files to /etc/systemd/system')
    .option('--output-dir <dir>', 'Custom output directory when used with --write')
    .action(async (opts: {
      interval: string
      binary: string
      config: string
      write?: boolean
      outputDir?: string
    }) => {
      await runInstallSystemdCommand(opts)
    })

  installCmd
    .command('cron')
    .description('Generate a cron schedule entry')
    .option('--interval <duration>', 'Pull interval (e.g. 5m, 1h)', '5m')
    .option('--binary <path>', 'Path to graft binary', '/usr/local/bin/graft')
    .option('--config <path>', 'Path to graft config file', '/etc/graft/graft.toml')
    .action((opts: { interval: string, binary: string, config: string }) => {
      runInstallCronCommand(opts)
    })

  installCmd
    .command('launchd')
    .description('Generate a macOS LaunchDaemon plist')
    .option('--interval <seconds>', 'Pull interval in seconds or duration (e.g. 300, 5m)', '300')
    .option('--binary <path>', 'Path to graft binary', '/usr/local/bin/graft')
    .option('--config <path>', 'Path to graft config file', '/etc/graft/graft.toml')
    .action((opts: { interval: string, binary: string, config: string }) => {
      runInstallLaunchdCommand(opts)
    })

  installCmd
    .command('windows')
    .description('Generate Windows Task Scheduler commands (PowerShell and schtasks)')
    .option('--interval <duration>', 'Pull interval (e.g. 5m, 1h)', '5m')
    .option('--binary <path>', 'Path to graft binary', 'C:\\Program Files\\graft\\graft.exe')
    .option(
      '--config <path>',
      'Path to graft config file',
      path.win32.join(process.env.ProgramData || 'C:\\ProgramData', 'graft', 'graft.toml'),
    )
    .action((opts: { interval: string, binary: string, config: string }) => {
      runInstallWindowsCommand(opts)
    })

  const configCmd = program
    .command('config')
    .description('Inspect or initialize Graft CLI configuration')

  configCmd
    .command('show')
    .description('Show parsed configuration with authentication token redacted')
    .option('--config <path>', 'Path to graft config TOML file')
    .action(async (opts: { config?: string }) => {
      await runConfigShowCommand(opts)
    })

  configCmd
    .command('init')
    .description('Create a starter configuration file with mode 0600')
    .option('--config <path>', 'Path to graft config TOML file')
    .option('--force', 'Overwrite existing configuration file')
    .action(async (opts: { config?: string, force?: boolean }) => {
      await runConfigInitCommand(opts)
    })

  return program
}

if (import.meta.main) {
  const program = createProgram()
  program.parseAsync(process.argv).catch((err: unknown) => {
    const message = err instanceof Error
      ? err.message
      : String(err)
    console.error(`Error: ${message}`)
    process.exit(1)
  })
}
