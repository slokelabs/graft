#!/usr/bin/env bun
/**
 * Sync repository README.md and docs/ pages into a GitHub Wiki directory.
 *
 * Usage: bun scripts/sync-wiki.ts --out-dir <dir> [--repo <owner/name>] [--ref <branch>]
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const ROOT = resolve(import.meta.dir, '..')

interface WikiPage {
  source: string
  wikiName: string
  sidebarLabel: string
}

const WIKI_PAGES: readonly WikiPage[] = [
  { source: 'README.md', wikiName: 'Home', sidebarLabel: 'Home' },
  { source: 'docs/architecture.md', wikiName: 'Architecture-and-Security', sidebarLabel: 'Architecture & Security' },
  { source: 'docs/deployment.md', wikiName: 'Deployment', sidebarLabel: 'Deployment' },
  { source: 'docs/agent.md', wikiName: 'Host-Agent', sidebarLabel: 'Host Agent & Delivery' },
  { source: 'docs/configuration.md', wikiName: 'Configuration', sidebarLabel: 'Configuration Reference' },
]

const PAGE_BY_SOURCE = new Map<string, string>(
  WIKI_PAGES.map(page => [page.source, page.wikiName]),
)

interface Options {
  outDir: string
  repo: string
  ref: string
}

function parseOptions(args: string[]): Options {
  const { values } = parseArgs({
    args,
    options: {
      'out-dir': { type: 'string' },
      'repo': { type: 'string', default: 'slokelabs/graft' },
      'ref': { type: 'string', default: 'main' },
    },
  })

  const outDir = values['out-dir']?.trim()
  if (!outDir)
    throw new Error('--out-dir is required')

  const repo = values.repo.trim()
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo))
    throw new Error(`Invalid --repo "${repo}" (expected "owner/name")`)

  const ref = values.ref.trim()
  if (!ref)
    throw new Error('--ref must not be empty')

  return {
    outDir: resolve(outDir),
    repo,
    ref,
  }
}

function rewriteTarget(rawTarget: string, sourceRelPath: string, options: Options): string {
  const target = rawTarget.trim()
  if (
    !target
    || target.startsWith('#')
    || target.startsWith('/')
    || /^[a-z][a-z0-9+.-]*:/i.test(target)
  ) {
    return rawTarget
  }

  const suffixIndex = target.search(/[?#]/)
  const pathPart = suffixIndex === -1
    ? target
    : target.slice(0, suffixIndex)
  const suffix = suffixIndex === -1
    ? ''
    : target.slice(suffixIndex)

  if (!pathPart)
    return rawTarget

  const sourceDir = posix.dirname(sourceRelPath)
  const joined = sourceDir === '.'
    ? pathPart
    : posix.join(sourceDir, pathPart)
  const normalized = posix.normalize(joined)

  if (normalized === '.' || normalized === '..' || normalized.startsWith('../'))
    return rawTarget

  if (normalized.startsWith('docs/assets/')) {
    if (!existsSync(join(ROOT, normalized)))
      throw new Error(`Missing asset referenced by ${sourceRelPath}: ${normalized}`)
    return `https://raw.githubusercontent.com/${options.repo}/${options.ref}/${normalized}${suffix}`
  }

  const wikiName = PAGE_BY_SOURCE.get(normalized)
  if (wikiName)
    return `${wikiName}${suffix}`

  return `https://github.com/${options.repo}/blob/${options.ref}/${normalized}${suffix}`
}

function rewriteSrcset(value: string, sourceRelPath: string, options: Options): string {
  return value
    .split(',')
    .map((candidate) => {
      const match = /^(\s*)(\S+)(\s[\s\S]*)?$/.exec(candidate)
      if (!match)
        return candidate
      const leading = match[1] ?? ''
      const url = match[2] ?? ''
      const descriptor = match[3] ?? ''
      return `${leading}${rewriteTarget(url, sourceRelPath, options)}${descriptor}`
    })
    .join(',')
}

function rewriteInlineChunk(chunk: string, sourceRelPath: string, options: Options): string {
  let result = chunk

  // HTML srcset attributes (double- and single-quoted)
  result = result.replace(
    /(\bsrcset\s*=\s*)"([^"]+)"/gi,
    (_full, prefix: string, value: string) => `${prefix}"${rewriteSrcset(value, sourceRelPath, options)}"`,
  )
  result = result.replace(
    /(\bsrcset\s*=\s*)'([^']+)'/gi,
    (_full, prefix: string, value: string) => `${prefix}'${rewriteSrcset(value, sourceRelPath, options)}'`,
  )

  // HTML src and href attributes (double- and single-quoted)
  result = result.replace(
    /(\b(?:src|href)\s*=\s*)"([^"]+)"/gi,
    (_full, prefix: string, value: string) => `${prefix}"${rewriteTarget(value, sourceRelPath, options)}"`,
  )
  result = result.replace(
    /(\b(?:src|href)\s*=\s*)'([^']+)'/gi,
    (_full, prefix: string, value: string) => `${prefix}'${rewriteTarget(value, sourceRelPath, options)}'`,
  )

  // Markdown links and images: [text](target) / ![alt](target "title")
  result = result.replace(
    /\]\(([^)\s]+)(\s[^)]*)?\)/g,
    (_full, destination: string, titlePart: string | undefined) => {
      const rest = titlePart ?? ''
      if (destination.startsWith('<') && destination.endsWith('>') && destination.length > 2) {
        const inner = destination.slice(1, -1)
        return `](<${rewriteTarget(inner, sourceRelPath, options)}>${rest})`
      }
      return `](${rewriteTarget(destination, sourceRelPath, options)}${rest})`
    },
  )

  return result
}

function transformOutsideInlineCode(line: string, transform: (chunk: string) => string): string {
  let out = ''
  let plainStart = 0
  let i = 0

  while (i < line.length) {
    if (line[i] !== '`') {
      i++
      continue
    }

    let ticks = 0
    while (i + ticks < line.length && line[i + ticks] === '`')
      ticks++

    const delimiter = '`'.repeat(ticks)
    let close = line.indexOf(delimiter, i + ticks)
    while (close !== -1) {
      const before = line[close - 1] ?? ''
      const after = line[close + ticks] ?? ''
      if (before !== '`' && after !== '`')
        break
      close = line.indexOf(delimiter, close + 1)
    }

    if (close === -1) {
      i += ticks
      continue
    }

    out += transform(line.slice(plainStart, i))
    out += line.slice(i, close + ticks)
    i = close + ticks
    plainStart = i
  }

  out += transform(line.slice(plainStart))
  return out
}

function rewriteMarkdown(content: string, sourceRelPath: string, options: Options): string {
  const lines = content.split('\n')
  let fence: { char: '`' | '~', length: number } | null = null

  const rewritten = lines.map((line) => {
    if (!fence) {
      const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line)
      if (openMatch) {
        const marker = openMatch[1] ?? ''
        const info = line.slice(openMatch[0].length)
        const char = marker[0] as '`' | '~'
        if (char !== '`' || !info.includes('`')) {
          fence = { char, length: marker.length }
          return line
        }
      }
    }
    else {
      const closePattern = fence.char === '`'
        ? /^ {0,3}(`{3,})[ \t]*$/
        : /^ {0,3}(~{3,})[ \t]*$/
      const closeMatch = closePattern.exec(line)
      if (closeMatch && (closeMatch[1]?.length ?? 0) >= fence.length)
        fence = null
      return line
    }

    const refDefMatch = /^( {0,3}\[[^\]]+\]:\s*)(\S+)(\s[\s\S]*)?$/.exec(line)
    if (refDefMatch) {
      const prefix = refDefMatch[1] ?? ''
      const destination = refDefMatch[2] ?? ''
      const rest = refDefMatch[3] ?? ''
      if (destination.startsWith('<') && destination.endsWith('>') && destination.length > 2) {
        const inner = destination.slice(1, -1)
        return `${prefix}<${rewriteTarget(inner, sourceRelPath, options)}>${rest}`
      }
      return `${prefix}${rewriteTarget(destination, sourceRelPath, options)}${rest}`
    }

    return transformOutsideInlineCode(line, chunk => rewriteInlineChunk(chunk, sourceRelPath, options))
  })

  return rewritten.join('\n')
}

function buildHomeFooter(options: Options): string {
  return [
    '---',
    '',
    `> _This wiki is automatically synced from [\`README.md\`](https://github.com/${options.repo}/blob/${options.ref}/README.md) and [\`docs/\`](https://github.com/${options.repo}/tree/${options.ref}/docs) in the main repository. Please submit edits via pull request rather than editing wiki pages directly._`,
    '',
  ].join('\n')
}

function buildSidebar(options: Options): string {
  const navLines = WIKI_PAGES.map(page =>
    page.wikiName === 'Home'
      ? '- [[Home]]'
      : `- [[${page.sidebarLabel}|${page.wikiName}]]`,
  )

  return [
    '### Graft Documentation',
    '',
    ...navLines,
    '',
    '### Project',
    '',
    `- [Releases](https://github.com/${options.repo}/releases)`,
    `- [Contributing](https://github.com/${options.repo}/blob/${options.ref}/CONTRIBUTING.md)`,
    `- [Security Policy](https://github.com/${options.repo}/blob/${options.ref}/SECURITY.md)`,
    '',
  ].join('\n')
}

async function removeStaleMarkdown(outDir: string, generatedFiles: Set<string>): Promise<string[]> {
  const entries = await readdir(outDir, { withFileTypes: true })
  const removed: string[] = []

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md'))
      continue
    if (generatedFiles.has(entry.name))
      continue
    await rm(join(outDir, entry.name))
    removed.push(entry.name)
  }

  return removed.sort()
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  await mkdir(options.outDir, { recursive: true })

  const generatedFiles = new Set<string>()

  for (const page of WIKI_PAGES) {
    const sourcePath = join(ROOT, page.source)
    const raw = await readFile(sourcePath, 'utf8')
    let transformed = rewriteMarkdown(raw, page.source, options).trimEnd()

    if (page.wikiName === 'Home')
      transformed = `${transformed}\n\n${buildHomeFooter(options)}`
    else
      transformed = `${transformed}\n`

    const fileName = `${page.wikiName}.md`
    await writeFile(join(options.outDir, fileName), transformed, 'utf8')
    generatedFiles.add(fileName)
    console.log(`Synced ${page.source} -> ${fileName}`)
  }

  const sidebarFile = '_Sidebar.md'
  await writeFile(join(options.outDir, sidebarFile), buildSidebar(options), 'utf8')
  generatedFiles.add(sidebarFile)
  console.log(`Generated ${sidebarFile}`)

  const removed = await removeStaleMarkdown(options.outDir, generatedFiles)
  for (const name of removed)
    console.log(`Removed stale ${name}`)
}

main().catch((err: unknown) => {
  console.error(`Wiki sync failed: ${err instanceof Error
    ? err.message
    : String(err)}`)
  process.exit(1)
})
