'use client'

import { useEffect, useRef, useState } from 'react'
import {
  getContracts,
  exportAllStorageData,
  rekeyAlerts,
  getAlerts,
  saveAlerts,
  getSettings,
  saveSettings,
} from '@/lib/storage'
import { syncSaveContract, syncDeleteContract } from '@/lib/contractSync'
import { getContracts, exportAllStorageData } from '@/lib/storage'
import { syncSaveContract, syncDeleteContract } from '@/lib/sync'
import {
  buildBackup,
  buildSnapshot,
  parseImport,
  planImport,
  type DuplicateStrategy,
  type ImportMode,
  type ImportParseResult,
} from '@/lib/importSchema'

const MAX_FILE_BYTES = 5 * 1024 * 1024

type ExportMode = 'contracts' | 'everything'

function contractKey(c: { contract_id: string; network: string }) {
  return `${c.contract_id}::${c.network}`
}

function gatherAlerts() {
  return getAlerts()
}

function gatherSettings() {
  return getSettings()
}

function applyAlerts(alerts: unknown) {
  if (Array.isArray(alerts)) saveAlerts(alerts)
}

function applySettings(settings: unknown) {
  if (settings && typeof settings === 'object') saveSettings(settings)
export function downloadBackup() {
  const contracts = getContracts()
  const payload = buildBackup(
    contracts,
    gatherAlerts(),
    gatherSettings(),
    exportAllStorageData()
  )
  const json = JSON.stringify(payload, null, 2)
  const url = URL.createObjectURL(
    new Blob([json], { type: 'application/json' })
  )
  const a = document.createElement('a')
  a.href = url
  a.download = `txwatch-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export default function ContractImportExport() {
  const [parsed, setParsed] = useState<ImportParseResult | null>(null)
  const [mode, setMode] = useState<ImportMode>('merge')
  const [dupes, setDupes] = useState<DuplicateStrategy>('skip')
  const [exportMode, setExportMode] = useState<ExportMode>('contracts')
  const [includeSecrets, setIncludeSecrets] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [failures, setFailures] = useState<string[]>([])
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [applying, setApplying] = useState(false)
  const previewRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (parsed) previewRef.current?.focus()
  }, [parsed])

  function handleExport() {
    if (exportMode === 'everything') {
      downloadBackup()
      return
    }
    const contracts = getContracts()
    const payload = buildSnapshot(contracts, { includeSecrets })
    const payload =
      exportMode === 'everything'
        ? buildBackup(contracts, gatherAlerts(), gatherSettings())
        ? buildBackup(
            contracts,
            gatherAlerts(),
            gatherSettings(),
            exportAllStorageData(),
            { includeSecrets }
          )
        : buildSnapshot(contracts, { includeSecrets })
    const json = JSON.stringify(payload, null, 2)
    const url = URL.createObjectURL(
      new Blob([json], { type: 'application/json' })
    )
    const a = document.createElement('a')
    a.href = url
    a.download = `txwatch-contracts-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target
    const file = input.files?.[0]
    setMessage(null)
    setFailures([])
    setParsed(null)
    setConfirmReplace(false)
    if (!file) return
    try {
      if (file.size > MAX_FILE_BYTES) {
        throw new Error('File is too large (max 5 MB).')
      }
      setParsed(parseImport(await file.text()))
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not read file')
    } finally {
      // Allow re-selecting the same file after fixing an error.
      input.value = ''
    }
  }

  const existingContracts = parsed ? getContracts() : []
  const existingById = new Map(existingContracts.map((x) => [x.id, x]))
  const plan = parsed
    ? planImport(existingContracts, parsed.contracts, mode, dupes)
    : null

  async function handleApply() {
    if (!plan) return
    if (mode === 'replace' && !confirmReplace) {
      setConfirmReplace(true)
      return
    }
    setApplying(true)
    setFailures([])
    const errors: string[] = []
    try {
      // Replace: alerts are keyed by on-chain contract_id, so when an
      // imported contract matches an existing (contract_id, network) we must
      // not delete the old contract's alerts — the history is still valid.
      const existing = getContracts()
      const existingIds = new Set(existing.map((c) => c.id))
      const importedKeys = new Set(plan.toSave.map(contractKey))
      const toDelete = plan.toDeleteIds.filter(
        (id) => !plan.toSave.some((c) => c.id === id)
      )

      for (const id of toDelete) {
        const old = existing.find((c) => c.id === id)
        const preserved = old ? importedKeys.has(contractKey(old)) : false
        try {
          await syncDeleteContract(id, { preserveAlerts: preserved })
        } catch (err) {
          errors.push(
            `Delete ${old?.contract_id ?? id}: ${err instanceof Error ? err.message : 'sync failed'}`
          )
        }
      }

      for (const contract of plan.toSave) {
        try {
          await syncSaveContract(contract, !existingIds.has(contract.id))
        } catch (err) {
          errors.push(
            `Save ${contract.contract_id}: ${err instanceof Error ? err.message : 'sync failed'}`
          )
        }
      }

      if (parsed?.alerts) applyAlerts(parsed.alerts)
      if (parsed?.settings) applySettings(parsed.settings)

      setFailures(errors)
      setMessage(
        errors.length === 0
          ? `Imported ${plan.toSave.length} contract(s).`
          : `Imported with ${errors.length} error(s).`
      )
      setParsed(null)
      setConfirmReplace(false)
    } finally {
      setApplying(false)
    }
  }

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Backup &amp; restore</h2>
      <div className="flex items-end gap-3">
        <label className="block text-sm text-zinc-400">
          Export
          <select
            value={exportMode}
            onChange={(e) => setExportMode(e.target.value as ExportMode)}
            className="block bg-zinc-900"
          >
            <option value="contracts">Contracts only</option>
            <option value="everything">Everything</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-400">
          <input
            type="checkbox"
            checked={includeSecrets}
            onChange={(e) => setIncludeSecrets(e.target.checked)}
          />
          Include signing secrets
        </label>
        <button
          onClick={handleExport}
          className="px-3 py-1.5 rounded bg-indigo-600 text-white text-sm"
        >
          Export
        </button>
      </div>
      {!includeSecrets && (
        <p className="text-xs text-amber-400">
          Webhook signing secrets are excluded from the export. You will need to
          re-enter them after importing.
        </p>
      )}
      <div>
        <label
          className="block text-sm text-zinc-400 mb-1"
          htmlFor="import-file"
        >
          Import contracts
        </label>
        <input
          id="import-file"
          type="file"
          accept="application/json,.json"
          onChange={handleFile}
        />
      </div>

      {parsed && plan && (
        <div
          ref={previewRef}
          tabIndex={-1}
          className="rounded border border-zinc-800 p-4 space-y-3 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
          data-testid="import-preview"
        >
          <p>
            {parsed.contracts.length} valid, {parsed.errors.length} invalid,{' '}
            {plan.duplicates.length} duplicate.
            {parsed.alerts !== undefined &&
              ` ${parsed.alerts.length} alert(s) to restore, ${parsed.skippedAlerts ?? 0} skipped.`}
          </p>
          {parsed.contracts.some((c) => !c.webhook_secret) && (
            <p className="text-amber-400">
              Imported contracts do not include webhook signing secrets. Re-enter
              them for each contract after importing.
            </p>
          )}
          {plan.toSave.length > 0 && (
            <div>
              <p className="text-zinc-400">To add / overwrite:</p>
              <ul className="list-disc pl-5">
                {plan.toSave.map((c) => (
                  <li key={c.id}>
                    {c.contract_id} ({c.network})
                  </li>
                ))}
              </ul>
            </div>
          )}
          {plan.toDeleteIds.length > 0 && (
            <div>
              <p className="text-zinc-400">To delete:</p>
              <ul className="list-disc pl-5 text-red-400">
                {plan.toDeleteIds.map((id) => {
                  const c = existingById.get(id)
                  return (
                    <li key={id}>
                      {c ? `${c.contract_id} (${c.network})` : id}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
          {parsed.errors.length > 0 && (
            <div>
              <p className="text-zinc-400">Invalid entries:</p>
              <ul className="list-disc pl-5 text-red-400">
                {parsed.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex items-center gap-3">
            <label className="text-zinc-400">
              Mode
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as ImportMode)}
                className="block bg-zinc-900"
              >
                <option value="merge">Merge</option>
                <option value="replace">Replace</option>
              </select>
            </label>
            <label className="text-zinc-400">
              Duplicates
              <select
                value={dupes}
                onChange={(e) => setDupes(e.target.value as DuplicateStrategy)}
                className="block bg-zinc-900"
              >
                <option value="skip">Skip</option>
                <option value="overwrite">Overwrite</option>
              </select>
            </label>
          </div>
          {confirmReplace && (
            <p className="text-red-400">
              Replace mode will delete contracts not present in the file. Click
              Import again to confirm.
            </p>
          )}
          <button
            onClick={handleApply}
            disabled={applying}
            className="px-3 py-1.5 rounded bg-indigo-600 text-white text-sm disabled:opacity-50"
          >
            {applying ? 'Importing…' : 'Import'}
          </button>
        </div>
      )}

      {message && <p className="text-sm text-zinc-300">{message}</p>}
      {failures.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-red-400">
          {failures.map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
                  co

/* … truncated 1208 chars — edit only what you need near the top … */
