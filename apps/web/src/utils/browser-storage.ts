export type StorageArea = 'localStorage' | 'sessionStorage'

// Privacy settings can block even the window getter. Quotas may also block
// writes to a store that can still be read.
export function withStorage<T>(area: StorageArea, action: (storage: Storage) => T, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    return action(window[area])
  } catch {
    return fallback
  }
}

export function readPreference(key: string) {
  return withStorage('localStorage', storage => storage.getItem(key), null)
}

export function writePreference(key: string, value: string) {
  withStorage('localStorage', storage => storage.setItem(key, value), undefined)
}
