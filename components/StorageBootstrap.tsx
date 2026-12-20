'use client'

import { useEffect } from 'react'
import { runMigrations } from '@/lib/migrations'
import { onTxWatchReset } from '@/lib/storage'

export default function StorageBootstrap() {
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
