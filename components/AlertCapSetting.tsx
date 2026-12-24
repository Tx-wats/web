'use client'

import { useState } from 'react'
import {
  getMaxAlertsPerContract,
  setMaxAlertsPerContract,
} from '@/lib/storage'

/** Lower bound matches the server-side minimum sanity check for the cap. */
const MIN_ALERT_CAP = 10
/** Upper bound: generous enough for any real contract without unbounded storage growth. */
const MAX_ALERT_CAP = 10000

/**
 * Settings field for `capAlertsPerContract` (#370): busy contracts silently
 * lose their oldest alerts once they hit the cap (500 by default), with no
 * UI to see or change it. This exposes the stored override.
 */
export default function AlertCapSetting() {
  const [cap, setCap] = useState(() => getMaxAlertsPerContract())
  const [draft, setDraft] = useState(() => String(getMaxAlertsPerContract()))

  const commit = () => {
    const next = Number(draft)
    if (
      !Number.isFinite(next) ||
      next < MIN_ALERT_CAP ||
      next > MAX_ALERT_CAP
    ) {
      setDraft(String(cap))
      return
    }
    const rounded = Math.floor(next)
    setMaxAlertsPerContract(rounded)
    setCap(rounded)
    setDraft(String(rounded))
  }

  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Alerts kept per contract</h2>
      <label className="block text-sm text-zinc-400" htmlFor="alert-cap">
        Maximum alerts stored per contract (oldest are dropped past this)
      </label>
      <div className="flex items-center gap-2">
        <input
          id="alert-cap"
          type="number"
          min={MIN_ALERT_CAP}
          max={MAX_ALERT_CAP}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            }
          }}
          className="w-28 bg-zinc-900 border border-zinc-800 rounded px-2 py-1"
        />
        <button
          type="button"
          onClick={commit}
          className="bg-zinc-800 hover:bg-zinc-700 rounded px-3 py-1 text-sm"
        >
          Save
        </button>
      </div>
    </section>
  )
}
