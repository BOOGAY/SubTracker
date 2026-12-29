import { withStorage, type StorageArea } from './browser-storage'

const TOKEN_KEY = 'subtracker.auth.token'
const USERNAME_KEY = 'subtracker.auth.username'

type Session = { token: string; username: string | null; remembered: boolean }

// A blocked write or removal can leave an older remembered login on disk.
// Hide only that login. A later sign-in from a different tab must be visible.
let pageSession: { session: Session | null; ignoredToken: string | null } | undefined
let revision = 0

// Anonymous requests can span a complete sign-in / sign-out cycle. Comparing
// just their initial and final tokens would treat both as the same session.
export function getSessionRevision() {
  return revision
}

function readSession(area: StorageArea): Session | null {
  return withStorage(area, storage => {
    const token = storage.getItem(TOKEN_KEY)
    return token ? { token, username: storage.getItem(USERNAME_KEY), remembered: area === 'localStorage' } : null
  }, null)
}

function currentSession() {
  const remembered = readSession('localStorage')
  if (pageSession) {
    if (!remembered || remembered.token === pageSession.ignoredToken) return pageSession.session
    pageSession = undefined
  }
  return remembered ?? readSession('sessionStorage')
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
  return Boolean(pageSession?.session)
}

export function retireDisplacedTabLogin() {
  if (isRememberedSession() && readSession('sessionStorage')) removeSession('sessionStorage')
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
  revision++
  if (remember && writeSession('localStorage', token, username)) {
    removeSession('sessionStorage')
    pageSession = undefined
    return
  }

  const removed = removeSession('localStorage')
  const saved = writeSession('sessionStorage', token, username)
  if (!saved) removeSession('sessionStorage')
  const ignoredToken = removed ? null : readSession('localStorage')?.token ?? null
  pageSession = saved && !ignoredToken
    ? undefined
    : { session: { token, username, remembered: false }, ignoredToken }
}

export function clearAuthSession() {
  if (typeof window === 'undefined') return
  revision++
  const localCleared = removeSession('localStorage')
  const tabCleared = removeSession('sessionStorage')
  pageSession = localCleared && tabCleared
    ? undefined
    : { session: null, ignoredToken: readSession('localStorage')?.token ?? null }
}
