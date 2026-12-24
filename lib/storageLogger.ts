export type StorageErrorHandler = (context: StorageErrorContext) => void

export interface StorageErrorContext {
  key: string
  rawValue: string | null
  error: unknown
  timestamp: string
}

const errorHandlers: StorageErrorHandler[] = []

let lastStorageError: StorageErrorContext | null = null

/**
 * Returns the most recent storage error reported via `emitStorageError`,
 * or `null` if no storage error has occurred yet. Used by the error
 * boundary to target only the corrupted key when offering a scoped reset.
 */
export function getLastStorageError(): StorageErrorContext | null {
  return lastStorageError
}

export function onStorageError(handler: StorageErrorHandler): () => void {
  errorHandlers.push(handler)

  let unsubscribed = false
  return () => {
    if (unsubscribed) return
    unsubscribed = true
    const index = errorHandlers.indexOf(handler)
    if (index !== -1) {
      errorHandlers.splice(index, 1)
    }
  }
}

export function clearStorageErrorHandlers(): void {
  errorHandlers.length = 0
  lastStorageError = null
}

function emitStorageError(ctx: StorageErrorContext): void {
  lastStorageError = ctx

  const isDev =
    typeof process !== 'undefined'
      ? process.env.NODE_ENV !== 'production'
      : true
  const debugEnabled =
    typeof process !== 'undefined'
      ? process.env.DEBUG_STORAGE === 'true'
      : false

  if (isDev || debugEnabled) {
    console.warn(
      `[storage] Parse error for key "${ctx.key}" at ${ctx.timestamp}:`,
      ctx.error,
      '\nRaw value (first 200 chars):',
      (ctx.rawValue ?? '').slice(0, 200)
    )
  }

  for (const handler of errorHandlers) {
    try {
      handler(ctx)
    } catch {
      // Never let a handler crash the app
    }
  }
}

/**
 * Reports a storage error (e.g. a validation failure) through the same
 * channel as parse errors so listeners and the error boundary can react.
 */
export function reportStorageError(
  key: string,
  rawValue: string | null,
  error: unknown
): void {
  emitStorageError({
    key,
    rawValue,
    error,
    timestamp: new Date().toISOString(),
  })
}

/**
 * Minimal logger used by storage helpers. Safe to call in non-browser or
 * test environments where `console` may be unavailable.
 */
export const storageLogger = {
  warn(...args: unknown[]): void {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn(...args)
    }
  },
}

export function safeParseStorage<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') {
    return fallback
  }

  const raw = localStorage.getItem(key)

  if (raw === null) {
    return fallback
  }

  try {
    return JSON.parse(raw) as T
  } catch (error) {
    emitStorageError({
      key,
      rawValue: raw,
      error,
      timestamp: new Date().toISOString(),
    })
    return fallback
  }
}
