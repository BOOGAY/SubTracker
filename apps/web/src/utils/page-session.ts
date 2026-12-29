import { clearAuthSession, getStoredToken, retireDisplacedTabLogin } from './auth-storage'

let owner: { check: (token: string | null) => boolean; expire: () => void } | undefined

// The mounted page owns its drafts and query cache. It must never borrow a
// replacement token from another tab, even before the storage event arrives.
export function isPageSessionCurrent(token = getStoredToken()) {
  return owner?.check(token) ?? true
}

export function expirePageSession() {
  if (owner) owner.expire()
  else clearAuthSession()
}

export function watchPageSession(readToken: () => string, onChange: () => void, expire: () => void) {
  retireDisplacedTabLogin()
  let invalidated = false
  const check = (token: string | null) => {
    if (!invalidated && token !== (readToken() || null)) {
      invalidated = true
      retireDisplacedTabLogin()
      onChange()
    }
    return !invalidated
  }
  owner = { check, expire }
  const refresh = () => check(getStoredToken())
  window.addEventListener('storage', refresh)
  window.addEventListener('pageshow', refresh)
  document.addEventListener('visibilitychange', refresh)
  refresh()
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener('pageshow', refresh)
    document.removeEventListener('visibilitychange', refresh)
    if (owner?.check === check) owner = undefined
  }
}
