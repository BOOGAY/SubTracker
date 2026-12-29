import { defineStore } from 'pinia'
import { api } from '@/composables/api'
import { clearAuthSession, getStoredToken, getStoredUsername, saveAuthSession } from '@/utils/auth-storage'
import { isPageSessionCurrent } from '@/utils/page-session'
import { t } from '@/locales'

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: getStoredToken() ?? '',
    username: getStoredUsername() ?? '',
    mustChangePassword: false
  }),
  getters: {
    isAuthenticated: (state) => Boolean(state.token)
  },
  actions: {
    setSession(token: string, username: string, remember = false, mustChangePassword = false) {
      if (!isPageSessionCurrent()) return false
      saveAuthSession(token, username, remember)
      this.token = token
      this.username = username
      this.mustChangePassword = mustChangePassword
      return true
    },
    setUser(username: string, mustChangePassword = false) {
      this.username = username
      this.mustChangePassword = mustChangePassword
    },
    clearSession() {
      if (!isPageSessionCurrent()) return false
      clearAuthSession()
      this.token = ''
      this.username = ''
      this.mustChangePassword = false
      return true
    },
    async login(username: string, password: string, rememberMe = false, rememberDays?: number) {
      const result = await api.login(username, password, rememberMe, rememberDays)
      if (!this.setSession(result.token, result.user.username, rememberMe, result.user.mustChangePassword)) {
        throw new Error(t('common.errors.sessionChanged'))
      }
      return result
    },
    async refreshCurrentUser() {
      const session = this.token
      const result = await api.getCurrentUser()
      if (session && session === this.token) this.setUser(result.user.username, result.user.mustChangePassword)
      return result.user
    }
  }
})
