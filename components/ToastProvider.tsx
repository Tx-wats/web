'use client'

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import Toast, { type ToastOptions, type ToastType } from './Toast'

interface QueuedToast extends ToastOptions {
  id: number
  message: string
  type: ToastType
}

interface ToastContextValue {
  showToast: (message: string, type: ToastType, options?: ToastOptions) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)
const MAX_TOASTS = 3

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<QueuedToast[]>([])
  const nextId = useRef(0)
  const regionRef = useRef<HTMLDivElement>(null)

  const showToast = useCallback(
    (message: string, type: ToastType, options: ToastOptions = {}) => {
      const toast = { id: ++nextId.current, message, type, ...options }
      setToasts((current) => [...current, toast].slice(-MAX_TOASTS))
    },
    []
  )

  const removeToast = useCallback((id: number) => {
    const activeElement = document.activeElement
    const toastElement = activeElement?.closest('[data-toast-id]')
    const focusedToastId = toastElement
      ? Number(toastElement.getAttribute('data-toast-id'))
      : null

    setToasts((current) => {
      const remaining = current.filter((item) => item.id !== id)

      if (focusedToastId === id) {
        // Restore focus after the toast is removed from the DOM.
        requestAnimationFrame(() => {
          const nextToast = regionRef.current?.querySelector<HTMLElement>(
            '[data-toast-id]'
          )
          if (nextToast) {
            nextToast.focus()
          } else {
            regionRef.current?.focus()
          }
        })
      }

      return remaining
    })
  }, [])

  const value = useMemo(() => ({ showToast }), [showToast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        ref={regionRef}
        role="region"
        aria-label="Notifications"
        tabIndex={-1}
        className="fixed right-4 z-[100] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-3 outline-none sm:right-6"
        style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 1rem)' }}
      >
        {toasts.map(({ id, ...toast }) => {
          const hasAction = Boolean(toast.action)
          const isError = toast.type === 'error'
          const duration =
            toast.duration ?? (isError || hasAction ? 0 : undefined)

          return (
            <div key={id} data-toast-id={id} className="pointer-events-auto">
              <Toast
                {...toast}
                duration={duration}
                onClose={() => removeToast(id)}
              />
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider')
  }
  return context
}
