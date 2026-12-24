'use client'

import { useEffect, useState } from 'react'
import {
  getStorageUsageBreakdown,
  type StorageUsageBreakdown,
} from '@/lib/storage'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * Shows how much of TxWatch's assumed localStorage quota is used by
 * contracts vs. alert history, and requests persistent storage so the
 * browser is less likely to evict it under disk pressure (#371, #372).
 */
export default function StorageUsageMeter() {
  const [usage, setUsage] = useState<StorageUsageBreakdown | null>(null)
  const [estimateQuota, setEstimateQuota] = useState<number | null>(null)
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [requesting, setRequesting] = useState(false)

  useEffect(() => {
    setUsage(getStorageUsageBreakdown())

    if (typeof navigator === 'undefined' || !navigator.storage) return

    navigator.storage
      .estimate?.()
      .then((estimate) => {
        if (typeof estimate.quota === 'number') setEstimateQuota(estimate.quota)
      })
      .catch(() => {
        // estimate() unsupported or failed; fall back to the assumed quota
      })

    navigator.storage
      .persisted?.()
      .then((value) => setPersisted(value))
      .catch(() => setPersisted(null))
  }, [])

  const handleRequestPersist = async () => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return
    setRequesting(true)
    try {
      const granted = await navigator.storage.persist()
      setPersisted(granted)
    } catch {
      // best effort; leave persisted state as-is
    } finally {
      setRequesting(false)
    }
  }

  if (!usage) return null

  const quota = estimateQuota ?? usage.quotaBytes
  const usedPct = quota > 0 ? Math.min(100, (usage.totalBytes / quota) * 100) : 0
  const nearLimit = usedPct >= 75

  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Local storage usage</h3>
        <span className="text-xs text-gray-600">
          {formatBytes(usage.totalBytes)} / {formatBytes(quota)} ({usedPct.toFixed(0)}%)
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100">
        <div
          className={`h-full ${nearLimit ? 'bg-red-500' : 'bg-blue-500'}`}
          style={{ width: `${usedPct}%` }}
        />
      </div>
      <dl className="grid grid-cols-2 gap-2 text-xs text-gray-700">
        <div>
          <dt className="text-gray-500">Contracts</dt>
          <dd>{formatBytes(usage.contractsBytes)}</dd>
        </div>
        <div>
          <dt className="text-gray-500">Alert history</dt>
          <dd>{formatBytes(usage.alertsBytes)}</dd>
        </div>
      </dl>
      {nearLimit && (
        <p className="text-xs text-amber-700">
          Storage is getting full. Consider exporting a backup below, or
          lowering alert retention.
        </p>
      )}
      <div className="flex items-center gap-2 border-t border-gray-100 pt-3 text-xs text-gray-700">
        <span>
          Persistent storage:{' '}
          {persisted === null
            ? 'unknown (unsupported in this browser)'
            : persisted
              ? 'granted — the browser will avoid evicting this data'
              : 'not granted — data may be cleared under storage pressure'}
        </span>
        {persisted === false && (
          <button
            type="button"
            onClick={handleRequestPersist}
            disabled={requesting}
            className="rounded-md border border-gray-300 px-2 py-1 font-medium hover:bg-gray-50 disabled:opacity-50"
          >
            {requesting ? 'Requesting…' : 'Request persistence'}
          </button>
        )}
      </div>
    </div>
  )
}
