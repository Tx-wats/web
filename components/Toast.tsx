'use client'

import { useEffect, useRef, useState } from 'react'

export type ToastType = 'success' | 'error' | 'warning'

export interface ToastOptions {
  duration?: number
  actionLabel?: string
  onAction?: () => void
}

interface ToastProps extends ToastOptions {
  message: string
  type: ToastType
  onClose?: () => void
}

/**
 * Toast notification component.
 *
 * Fixes (issue #112):
 * - onClose is stored in a ref so the timer only depends on `duration` and
 *   never restarts on parent re-renders that pass a new inline arrow function.
 * - Adds role="status" / aria-live="polite" so screen readers announce it.
 * - Adds a dismiss button so users can close it immediately.
 * - Uses custom keyframe classes defined in tailwind.config.ts (no plugin needed).
 */
export default function Toast({
  message,
  type,
  duration = 4000,
  onClose,
  actionLabel,
  onAction,
}: ToastProps) {
  const [isVisible, setIsVisible] = useState(true)
  const [isPaused, setIsPaused] = useState(false)
  const remainingTimeRef = useRef(duration)
  const timerStartedAtRef = useRef(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)

  // Errors and toasts with an action stay on screen longer (or until
  // dismissed) so keyboard users have time to read and act on them (#663).
  const effectiveDuration =
    type === 'error' || (actionLabel && onAction)
      ? Math.max(duration, 10000)
      : duration

  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    remainingTimeRef.current = effectiveDuration
  }, [effectiveDuration])

  useEffect(() => {
    if (isPaused || !isVisible) return

    timerStartedAtRef.current = Date.now()
    const timer = setTimeout(() => {
      setIsVisible(false)
      onCloseRef.current?.()
    }, remainingTimeRef.current)
    return () => clearTimeout(timer)
  }, [effectiveDuration, isPaused, isVisible])

  // When a focused toast closes, move focus to a sensible fallback so
  // keyboard users do not lose their position (#663).
  useEffect(() => {
    if (isVisible) return
    const active = document.activeElement
    const container = containerRef.current
    const hadFocus =
      container !== null && active !== null && container.contains(active)
    if (!hadFocus) return

    const previous = previouslyFocusedRef.current
    if (previous && document.contains(previous)) {
      previous.focus()
    } else {
      // Fall back to the toast region (or main content) if available.
      const region =
        document.querySelector<HTMLElement>('[data-toast-region]') ??
        document.querySelector<HTMLElement>('main')
      region?.focus()
    }
  }, [isVisible])

  if (!isVisible) return null

  const bgColor =
    type === 'success'
      ? 'bg-emerald-500/10 border-emerald-500/20'
      : type === 'warning'
        ? 'bg-amber-500/10 border-amber-500/20'
        : 'bg-red-500/10 border-red-500/20'
  const textColor =
    type === 'success'
      ? 'text-emerald-400'
      : type === 'warning'
        ? 'text-amber-400'
        : 'text-red-400'
  const icon = type === 'success' ? '✓' : type === 'warning' ? '!' : '✕'

  function dismiss() {
    setIsVisible(false)
    onCloseRef.current?.()
  }

  function handleAction() {
    onAction?.()
    dismiss()
  }

  function pauseTimer() {
    if (isPaused) return
    remainingTimeRef.current = Math.max(
      0,
      remainingTimeRef.current - (Date.now() - timerStartedAtRef.current)
    )
    setIsPaused(true)
  }

  function handleFocus() {
    if (!previouslyFocusedRef.current) {
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        !containerRef.current?.contains(active)
      ) {
        previouslyFocusedRef.current = active
      }
    }
    pauseTimer()
  }

  function handleBlur(event: React.FocusEvent<HTMLDivElement>) {
    // Focus moving within the toast should not resume the timer.
    if (
      event.relatedTarget instanceof Node &&
      containerRef.current?.contains(event.relatedTarget)
    ) {
      return
    }
    setIsPaused(false)
  }

  return (
    <div
      ref={containerRef}
      role="status"
      // Errors interrupt so a failed save is heard immediately; successes wait
      // for a pause in speech (#538).
      aria-live={type === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={pauseTimer}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={`w-full px-4 py-3 rounded-lg border ${bgColor} ${textColor} text-sm flex items-center gap-2 animate-toast-in`}
    >
      <span className="font-bold" aria-hidden="true">
        {icon}
      </span>
      <span className="flex-1">{message}</span>

      {actionLabel && onAction && (
        <button
          type="button"
          onClick={handleAction}
          className="ml-2 font-semibold underline underline-offset-2 hover:opacity-80"
        >
          {actionLabel}
        </button>
      )}

      {/* Dismiss button */}
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss notification"
        className="ml-1 opacity-60 hover:opacity-100 transition-opacity"
      >
        <svg
          className="w-3.5 h-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M6 18L18 6M6 6l12 12"
          />
        </svg>
      </button>
    </div>
  )
}
