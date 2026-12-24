/**
 * Credentials for tx-watch-core requests made by apiFetch (#256).
 * See docs/API_AUTH.md for the server contract.
 *
 * The token provider is pluggable: by default it sends the API key entered in
 * Settings, and an app can replace it (e.g. with a Freighter-signed challenge)
 * via setAuthTokenProvider.
 */

import { testApiConnection } from './api'

/** Returns a full Authorization header value (e.g. `Bearer abc`), or nothing to send none. */
export type AuthTokenProvider = () =>
  string | null | undefined | Promise<string | null | undefined>

/** Fired on window when the core rejects a request with 401. */
export const AUTH_REQUIRED_EVENT = 'txwatch:auth-required'

import { API_KEY_SESSION_KEY } from '@/lib/storageKeys'

/**
 * Session-scoped so the key is not written to persistent storage or included
 * in backups/exports.
 */
export { API_KEY_SESSION_KEY }

export function getApiKey(): string | null {
  try {
    return sessionStorage.getItem(API_KEY_SESSION_KEY)
  } catch {
    return null
  }
}

export function setApiKey(key: string | null): void {
  try {
    if (key) sessionStorage.setItem(API_KEY_SESSION_KEY, key)
    else sessionStorage.removeItem(API_KEY_SESSION_KEY)
  } catch {
    // storage unavailable: the key simply won't be sent
  }
}

/** Persistent copies used only when the user opts in to "remember". */
export const API_KEY_REMEMBERED_KEY = 'txwatch_api_key_remembered'
export const API_KEY_REMEMBER_FLAG = 'txwatch_api_key_remember'

export function isRemembered(): boolean {
  try {
    return localStorage.getItem(API_KEY_REMEMBER_FLAG) === '1'
  } catch {
    return false
  }
}

export function setRemembered(remember: boolean): void {
  try {
    if (remember) {
      localStorage.setItem(API_KEY_REMEMBER_FLAG, '1')
      const key = getApiKey()
      if (key) localStorage.setItem(API_KEY_REMEMBERED_KEY, key)
    } else {
      localStorage.removeItem(API_KEY_REMEMBER_FLAG)
      localStorage.removeItem(API_KEY_REMEMBERED_KEY)
    }
  } catch {
    // storage unavailable: nothing to persist
  }
}

/** Remove the session key and any remembered copy. */
export function clearApiKey(): void {
  setApiKey(null)
  try {
    localStorage.removeItem(API_KEY_REMEMBERED_KEY)
  } catch {
    // storage unavailable
  }
}

/** Load a remembered key into the session key on startup. */
export function restoreRememberedApiKey(): void {
  if (getApiKey() || !isRemembered()) return
  try {
    const remembered = localStorage.getItem(API_KEY_REMEMBERED_KEY)
    if (remembered) setApiKey(remembered)
  } catch {
    // storage unavailable
  }
}

restoreRememberedApiKey()

export interface ConnectionTestResult {
  ok: boolean
  message: string
}

/** Test an API key against the core without persisting it. */
export async function testConnection(key: string): Promise<ConnectionTestResult> {
  const trimmed = key.trim()
  if (!trimmed) return { ok: false, message: 'Enter an API key to test.' }
  try {
    const result = await testApiConnection(trimmed)
    if (typeof result === 'string') return { ok: true, message: result }
    if (result && typeof result === 'object') {
      const ok = 'ok' in result ? Boolean((result as { ok?: unknown }).ok) : true
      const message =
        'message' in result && typeof (result as { message?: unknown }).message === 'string'
          ? (result as { message: string }).message
          : ok
            ? 'Connection successful.'
            : 'Connection failed.'
      return { ok, message }
    }
    return { ok: true, message: 'Connection successful.' }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Connection failed.',
    }
  }
}

export const apiKeyTokenProvider: AuthTokenProvider = () => {
  const key = getApiKey()
  return key ? `Bearer ${key}` : null
}

let tokenProvider: AuthTokenProvider | null = apiKeyTokenProvider

/** Replace the token provider; pass null to send no credentials. */
export function setAuthTokenProvider(provider: AuthTokenProvider | null): void {
  tokenProvider = provider
}

export async function getAuthorizationHeader(): Promise<string | null> {
  return (await tokenProvider?.()) || null
}

/** Ask the UI to prompt the user to re-authenticate. */
export function notifyAuthRequired(): void {
  if (typeof window !== 'undefined')
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT))
}
