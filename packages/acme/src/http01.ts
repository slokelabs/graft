import type { Http01Store } from './types'

export function createHttp01Store(): Http01Store {
  const store = new Map<string, string>()

  return {
    set(token: string, keyAuth: string): void {
      store.set(token, keyAuth)
    },
    get(token: string): string | undefined {
      return store.get(token)
    },
    delete(token: string): void {
      store.delete(token)
    },
  }
}
