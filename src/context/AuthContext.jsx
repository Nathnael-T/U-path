import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { apiRequest } from '../lib/api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const [logoutLoading, setLogoutLoading] = useState(false)
  const [error, setError] = useState('')
  const [profileError, setProfileError] = useState('')

  const loadProfile = useCallback(async () => {
    setProfileError('')
    try {
      const { profile: nextProfile } = await apiRequest('/api/profiles/me')
      setProfile(nextProfile)
      return null
    } catch (loadError) {
      if (loadError.status === 404) {
        setProfile(null)
        return null
      }
      setProfileError(loadError.message)
      return loadError
    }
  }, [])

  const refreshSession = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const { user: currentUser } = await apiRequest('/api/auth/me')
      setUser(currentUser)
      await loadProfile()
      return currentUser
    } catch (loadError) {
      if (loadError.status === 401) {
        setUser(null)
        setProfile(null)
        return null
      }
      setUser(null)
      setProfile(null)
      setError(loadError.message)
      return null
    } finally {
      setLoading(false)
    }
  }, [loadProfile])

  useEffect(() => {
    const handleUnauthorized = () => {
      setUser(null)
      setProfile(null)
    }
    window.addEventListener('upath:unauthorized', handleUnauthorized)
    refreshSession()
    return () => window.removeEventListener('upath:unauthorized', handleUnauthorized)
  }, [refreshSession])

  const signIn = useCallback(async ({ email, password }) => {
    const { user: authenticatedUser } = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    })
    setError('')
    setUser(authenticatedUser)
    await loadProfile()
    return authenticatedUser
  }, [loadProfile])

  const signUp = useCallback(async ({ email, password, displayName }) => {
    await apiRequest('/api/auth/register', {
      method: 'POST',
      body: { email, password },
    })
    const { user: authenticatedUser } = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    })
    setError('')
    setUser(authenticatedUser)
    await loadProfile()

    if (displayName.trim()) {
      try {
        const { profile: updatedProfile } = await apiRequest('/api/profiles/me', {
          method: 'PATCH',
          body: { display_name: displayName.trim() },
        })
        setProfile(updatedProfile)
        setProfileError('')
      } catch (updateError) {
        setProfileError(updateError.message)
      }
    }
    return authenticatedUser
  }, [loadProfile])

  const signOut = useCallback(async () => {
    setLogoutLoading(true)
    setUser(null)
    setProfile(null)
    setProfileError('')
    setError('')
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' })
    } finally {
      setLogoutLoading(false)
    }
  }, [])

  const value = useMemo(() => ({
    user,
    profile,
    loading,
    logoutLoading,
    error,
    profileError,
    signIn,
    signUp,
    signOut,
    refreshSession,
  }), [error, loading, logoutLoading, profile, profileError, refreshSession, signIn, signOut, signUp, user])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}
