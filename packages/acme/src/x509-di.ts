// perfectionist sorts side-effect imports after value imports. Loading
// @peculiar/x509 before reflect-metadata throws from tsyringe, so this
// module keeps that order fixed.
/* eslint-disable perfectionist/sort-imports, antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   reflect-metadata must load before tsyringe, and the CJS build has to be
   the same module @peculiar/x509 closes over inside a single-file bundle. */
import 'reflect-metadata'
import { AsyncLocalStorage } from 'node:async_hooks'
// tsyringe is not a direct dependency. This is the CJS build @peculiar/x509
// resolves, as a static path so `bun build --target=bun` inlines the same
// module x509 closes over. A runtime createRequire() would patch a second
// container that the single-file bundle never calls.
// @ts-expect-error The CJS file has no declarations; typings live on the package root.
import { container as tsyringeContainer } from '../../../node_modules/.bun/tsyringe@4.10.0/node_modules/tsyringe/dist/cjs/index.js'
import * as x509 from '@peculiar/x509'
/* eslint-enable perfectionist/sort-imports */

interface TsyringeContainer {
  resolve: (token: unknown, ...args: unknown[]) => unknown
  resolveAll: (token: unknown, ...args: unknown[]) => unknown[]
}

const container = tsyringeContainer as TsyringeContainer

// acme-client depends on @peculiar/x509@1, which registers into the same
// global tsyringe container as @peculiar/x509@3. resolveAll() walks every
// registration and returns the first hit, so a v1 algorithm can hand v3 a
// v1 AlgorithmIdentifier. v3's schema storage then throws
// "Cannot get schema for 'AlgorithmIdentifier'".
//
// Unbundled stacks still name @peculiar/x509@1 and @peculiar/x509@3. A
// `bun build --target=bun` graft-server is one file, so those paths are gone
// and createRequire() would also patch a different tsyringe copy than the
// one bundled with x509. Our calls opt into v3 with withX509V3(); every
// other caller (acme-client) stays on v1.

const PROVIDER = 'crypto.algorithmProvider'
const ALGORITHM = 'crypto.algorithm'
const FORMATTER = 'crypto.signatureFormatter'
const SHARED_TOKENS = new Set([PROVIDER, ALGORITHM, FORMATTER])

const V3_CLASSES: Array<abstract new (...args: never[]) => object> = [
  x509.AlgorithmProvider,
  x509.EcAlgorithm,
  x509.RsaAlgorithm,
  x509.ShaAlgorithm,
  x509.EdAlgorithm,
  x509.MlDsaAlgorithm,
  x509.SlhDsaAlgorithm,
  x509.AsnDefaultSignatureFormatter,
  x509.AsnEcSignatureFormatter,
]

const V3_STACK = /@peculiar\+x509@3|@peculiar\/x509@3/
const V1_STACK = /@peculiar\+x509@1|@peculiar\/x509@1|[/\\]x509\.cjs\.js|[/\\]x509\.es\.js/

type Generation = 'v3' | 'v1'

const generationStore = new AsyncLocalStorage<Generation>()

/** Run Peculiar x509 v3 calls against the v3 DI registrations. */
export function withX509V3<T>(fn: () => T): T {
  return generationStore.run('v3', fn)
}

function generationOnStack(): Generation | null {
  const stack = new Error('x509-di stack inspection').stack ?? ''
  const v3At = stack.search(V3_STACK)
  const v1At = stack.search(V1_STACK)
  if (v3At === -1 && v1At === -1)
    return null
  if (v1At === -1)
    return 'v3'
  if (v3At === -1)
    return 'v1'
  return v3At < v1At
    ? 'v3'
    : 'v1'
}

function currentGeneration(): Generation {
  return generationStore.getStore() ?? generationOnStack() ?? 'v1'
}

function isV3Instance(value: unknown): boolean {
  return typeof value === 'object'
    && value !== null
    && V3_CLASSES.some(ctor => value instanceof ctor)
}

const PATCH = Symbol.for('graft.x509.tsyringe-isolation')
const patched = container as typeof container & { [PATCH]?: true }
if (!patched[PATCH]) {
  patched[PATCH] = true
  const originalResolve = container.resolve.bind(container)
  const originalResolveAll = container.resolveAll.bind(container)

  container.resolveAll = (token: unknown, ...args: unknown[]) => {
    const all = originalResolveAll(token, ...args)
    if (!SHARED_TOKENS.has(String(token)))
      return all
    const wantV3 = currentGeneration() === 'v3'
    const selected = all.filter(item => isV3Instance(item) === wantV3)
    return selected.length > 0
      ? selected
      : all
  }

  container.resolve = (token: unknown, ...args: unknown[]) => {
    if (token === PROVIDER) {
      const selected = container.resolveAll(token)
      const match = selected[selected.length - 1]
      if (match != null)
        return match
    }
    return originalResolve(token, ...args)
  }
}

export { x509 }
