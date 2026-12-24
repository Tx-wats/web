'use client'

import { useEffect, useState } from 'react'
import { runMigrations } from '@/lib/migrations'
import { onTxWatchReset } from '@/lib/storage'
import { onStorageError, getQuarantinedEntries } from '@/lib/storage'

interface QuarantinedEntry {
  key: string
  raw: string
}

export default function StorageBootstrap() {
  const [quarantined, setQuarantined] = useState<QuarantinedEntry[]>([])

  useEffect(() => {
    runMigrations()
  }, [])

  // "Reset app data" (#368) clears storage but previously left this tab's
  // React state (and every other open tab) showing the deleted contracts.
  // Reload every tab that notices the reset, including the one that
  // triggered it.
  useEffect(() => {
    return onTxWatchReset(() => {
      window.location.reload()
    })
  }, [])

  return null
}
  useEffect(() => {
    const unsubscribe = onStorageError((error) => {
      if (error?.quarantineKey) {
        setQuarantined((prev) => {
          if (prev.some((entry) => entry.key === error.quarantineKey)) {
            return prev
          }
          return [
            ...prev,
            { key: error.quarantineKey, raw: error.raw ?? '' },
          ]
        })
      }
    })

    // Surface any entries quarantined before this component mounted.
    const existing = getQuarantinedEntries()
    if (existing.length > 0) {
      setQuarantined((prev) => {
        const merged = [...prev]
        for (const entry of existing) {
          if (!merged.some((e) => e.key === entry.key)) {
            merged.push(entry)
          }
        }
        return merged
      })
    }

    return () => {
      unsubscribe()
    }
  }, [])

  const handleDownload = () => {
    const payload = JSON.stringify(
      quarantined.map((entry) => ({
        key: entry.key,
        raw: entry.raw,
      })),
      null,
      2
    )
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `txwatch-corrupt-${Date.now()}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const handleDismiss = () => {
    setQuarantined([])
  }

  if (quarantined.length === 0) {
    return null
  }

  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 rounded-lg border border-amber-400 bg-amber-50 p-4 shadow-lg"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="text-sm text-amber-900">
          <p className="font-semibold">
            Some saved data could not be read and was quarantined.
          </p>
          <p className="mt-1">
            The original data was preserved before being replaced. You can
            download a copy to recover it.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={handleDownload}
            className="rounded bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700"
          >
            Download
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            className="rounded px-2 py-1.5 text-sm text-amber-900 hover:bg-amber-100"
            aria-label="Dismiss"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  )
}
