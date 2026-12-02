import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { durationToCronExpression, formatDurationSeconds, parseIntervalSeconds } from '../duration'

export interface InstallSystemdOptions {
  interval: string
  binary: string
  config: string
  write?: boolean
  outputDir?: string
}

export interface SystemdUnitFiles {
  service: string
  timer: string
}

export function generateSystemdUnits(options: {
  interval: string
  binary: string
  config: string
}): SystemdUnitFiles {
  const seconds = parseIntervalSeconds(options.interval)
  const systemdInterval = formatDurationSeconds(seconds)

  const service = `[Unit]
Description=Graft TLS Certificate Pull Agent
Documentation=https://github.com/slokelabs/graft
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=${options.binary} pull --config ${options.config}
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=read-only
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
`

  const timer = `[Unit]
Description=Run Graft TLS Certificate Pull Agent periodically
Documentation=https://github.com/slokelabs/graft

[Timer]
OnBootSec=1m
OnUnitActiveSec=${systemdInterval}
RandomizedDelaySec=30s
Persistent=true
Unit=graft.service

[Install]
WantedBy=timers.target
`

  return { service, timer }
}

export async function runInstallSystemdCommand(options: InstallSystemdOptions): Promise<void> {
  const units = generateSystemdUnits(options)

  if (options.write) {
    const dir = options.outputDir ?? '/etc/systemd/system'
    await mkdir(dir, { recursive: true })
    const servicePath = path.join(dir, 'graft.service')
    const timerPath = path.join(dir, 'graft.timer')
    await writeFile(servicePath, units.service, { encoding: 'utf8', mode: 0o644 })
    await writeFile(timerPath, units.timer, { encoding: 'utf8', mode: 0o644 })
    console.log(`Wrote ${servicePath}`)
    console.log(`Wrote ${timerPath}`)
    console.log('')
    console.log('Enable and start the timer with:')
    console.log('  sudo systemctl daemon-reload')
    console.log('  sudo systemctl enable --now graft.timer')
    return
  }

  console.log('# /etc/systemd/system/graft.service')
  console.log(units.service.trimEnd())
  console.log('')
  console.log('# /etc/systemd/system/graft.timer')
  console.log(units.timer.trimEnd())
  console.log('')
  console.log('# To install directly, re-run with --write, then:')
  console.log('# sudo systemctl daemon-reload && sudo systemctl enable --now graft.timer')
}

export function generateCronLine(options: {
  interval: string
  binary: string
  config: string
}): string {
  const expr = durationToCronExpression(options.interval)
  return `${expr} ${options.binary} pull --config ${options.config} >> /var/log/graft.log 2>&1`
}

export function runInstallCronCommand(options: {
  interval: string
  binary: string
  config: string
}): void {
  const line = generateCronLine(options)
  console.log('# Add this line via "crontab -e" or /etc/cron.d/graft:')
  console.log(line)
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function generateLaunchdPlist(options: {
  interval: string
  binary: string
  config: string
}): string {
  const intervalSeconds = parseIntervalSeconds(options.interval)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.slokelabs.graft</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(options.binary)}</string>
    <string>pull</string>
    <string>--config</string>
    <string>${escapeXml(options.config)}</string>
  </array>
  <key>StartInterval</key>
  <integer>${intervalSeconds}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/var/log/graft.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/graft.err.log</string>
</dict>
</plist>
`
}

export function runInstallLaunchdCommand(options: {
  interval: string
  binary: string
  config: string
}): void {
  const plist = generateLaunchdPlist(options)
  console.log('<!-- Save to /Library/LaunchDaemons/com.slokelabs.graft.plist -->')
  console.log('<!-- Load with: sudo launchctl load -w /Library/LaunchDaemons/com.slokelabs.graft.plist -->')
  console.log(plist.trimEnd())
}

export interface WindowsTaskCommands {
  powershell: string
  /** null when the paths cannot be safely quoted for cmd.exe. */
  schtasks: string | null
}

const WINDOWS_TASK_NAME = 'Graft Certificate Pull'
const MINUTES_PER_DAY = 24 * 60
// Task Scheduler repetition intervals must be between 1 minute and 31 days.
const MAX_WINDOWS_TASK_MINUTES = 31 * MINUTES_PER_DAY

/**
 * Quotes a value as a PowerShell single-quoted literal. PowerShell also treats
 * typographic single quotes as delimiters, so they are doubled as well.
 */
function quotePowerShell(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`
}

export function generateWindowsTaskCommand(options: {
  interval: string
  binary: string
  config: string
}): WindowsTaskCommands {
  for (const value of [options.binary, options.config]) {
    if (/["\r\n]/.test(value)) {
      throw new Error(`Windows paths cannot contain quotes or line breaks: ${JSON.stringify(value)}`)
    }
  }

  const minutes = Math.max(1, Math.round(parseIntervalSeconds(options.interval) / 60))
  if (minutes > MAX_WINDOWS_TASK_MINUTES) {
    throw new Error(`Interval "${options.interval}" exceeds the Task Scheduler maximum of 31 days`)
  }

  const argument = `pull --config "${options.config}"`
  const powershell = [
    `$action = New-ScheduledTaskAction -Execute ${quotePowerShell(options.binary)} -Argument ${quotePowerShell(argument)}`,
    `$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes ${minutes})`,
    '$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew',
    `Register-ScheduledTask -TaskName ${quotePowerShell(WINDOWS_TASK_NAME)} -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest -Force`,
  ].join('\n')

  // schtasks only accepts /SC MINUTE up to 1439; longer intervals use whole days.
  const schedule = minutes < MINUTES_PER_DAY
    ? `/SC MINUTE /MO ${minutes}`
    : `/SC DAILY /MO ${Math.round(minutes / MINUTES_PER_DAY)}`
  // The escaped quotes inside /TR leave cmd.exe metacharacters unprotected.
  const unsafeForCmd = /[&|<>^%]/.test(`${options.binary}${options.config}`)
  const schtasks = unsafeForCmd
    ? null
    : `schtasks /Create /TN "${WINDOWS_TASK_NAME}" /TR "\\"${options.binary}\\" pull --config \\"${options.config}\\"" ${schedule} /RU SYSTEM /RL HIGHEST /F`

  return { powershell, schtasks }
}

export function runInstallWindowsCommand(options: {
  interval: string
  binary: string
  config: string
}): void {
  const task = generateWindowsTaskCommand(options)
  console.log('# Run in an elevated PowerShell prompt to register the scheduled task:')
  console.log(task.powershell)
  if (task.schtasks) {
    console.log('')
    console.log('# Alternative for an elevated Command Prompt (cmd.exe):')
    console.log(`# ${task.schtasks}`)
  }
  console.log('')
  console.log('# The task runs as SYSTEM: make sure the config file and the data_dir and')
  console.log('# cert_dir it references are accessible to that account.')
}
