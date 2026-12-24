'use client'

import { useEffect, useRef } from 'react'
import { pruneOldAlerts } from '@/lib/storage'
import { useToast } from '@/components/ToastProvider'

type PruneResult = { prunedCount?: number; runId?: string | number }
type PrunedEventDetail = { prunedCount?: number; runId?: string | number }

/** Prunes expired alerts once on app start, independent of contract edits. */
export default function AlertPruner() {
  const { showToast } = useToast()
  const lastRunRef = useRef<string | number | null>(null)

  const onAlertsPruned = (detail: PrunedEventDetail | null | undefined) => {
    const count = detail?.prunedCount ?? 0
    if (count <= 0) return

    const runId = detail?.runId
    if (runId !== undefined && runId !== null) {
      if (lastRunRef.current === runId) return
      lastRunRef.current = runId
    }

    showToast(
      `Removed ${count} old alert${count === 1 ? '' : 's'} to free up storage space.`,
      'warning',
    )
  }

  useEffect(() => {
    const result = pruneOldAlerts() as PruneResult | null | undefined
    if (result && typeof result === 'object') {
      onAlertsPruned(result)
    }
  }, [showToast])

  useEffect(() => {
    const handlePruned = (event: Event) => {
      const detail = (event as CustomEvent<PrunedEventDetail>).detail
      onAlertsPruned(detail)
    }

    window.addEventListener('txwatch:alerts-pruned', handlePruned)
    return () => {
      window.removeEventListener('txwatch:alerts-pruned', handlePruned)
    }
  }, [showToast])

  return null
}