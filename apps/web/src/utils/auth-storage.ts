import { withStorage, type StorageArea } from './browser-storage'

const TOKEN_KEY = 'subtracker.auth.token'
const USERNAME_KEY = 'subtracker.auth.username'

type Session = { token: string; username: string | null; remembered: boolean }

// undefined reads browser storage. null keeps a failed removal from reviving
// an old login on this page. A memory-only login never survives a refresh.
let pageSession: Session | null | undefined

function readSession(area: StorageArea): Session | null {
  return withStorage(area, storage => {
    const token = storage.getItem(TOKEN_KEY)
    return token ? { token, username: storage.getItem(USERNAME_KEY), remembered: area === 'localStorage' } : null
  }, null)
}

function currentSession() {
  if (pageSession !== undefined) return pageSession
  return readSession('localStorage') ?? readSession('sessionStorage')
}

export function getStoredToken() {
  return currentSession()?.token ?? null
}

export function getStoredUsername() {
  return currentSession()?.username ?? null
}

export function isRememberedSession() {
  return currentSession()?.remembered ?? false
}

export function isPageOnlySession() {
  return Boolean(pageSession)
}

function removeSession(area: StorageArea) {
  return withStorage(area, storage => {
    storage.removeItem(TOKEN_KEY)
    storage.removeItem(USERNAME_KEY)
    return true
  }, false)
}

function writeSession(area: StorageArea, token: string, username: string) {
  return withStorage(area, storage => {
    storage.setItem(USERNAME_KEY, username)
    storage.setItem(TOKEN_KEY, token)
    return storage.getItem(TOKEN_KEY) === token
  }, false)
}

export function saveAuthSession(token: string, username: string, remember = false) {
  if (typeof window === 'undefined') return
  if (remember && writeSession('localStorage', token, username)) {
    removeSession('sessionStorage')
    pageSession = undefined
    return
  }

  const removed = removeSession('localStorage')
  const saved = writeSession('sessionStorage', token, username)
  if (!saved) removeSession('sessionStorage')
  pageSession = saved && (removed || !readSession('localStorage'))
    ? undefined
    : { token, username, remembered: false }
}

export function clearAuthSession() {
  if (typeof window === 'undefined') return
  const localCleared = removeSession('localStorage')
  const tabCleared = removeSession('sessionStorage')
  pageSession = localCleared && tabCleared ? undefined : null
}
