'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { WatchedContract, AlertPayload, AlertRule, WebhookFormat, isRuleEnabled } from '@/types'
import { WEBHOOK_FORMAT_LABELS, suggestWebhookFormat } from '@/lib/webhookFormat'
import { DUPLICATE_CONTRACT_KEY } from '@/lib/storageKeys'
import WebhookFormatField from '@/components/WebhookFormatField'
import {
  syncSaveContract,
  syncDeleteContract,
  isConflictError,
  refreshContracts,
} from '@/lib/contractSync'
import {
  getContract,
  getAlerts,
  getContracts,
  deleteAlertsByNetwork,
  getMaxAlertsPerContract,
} from '@/lib/storage'
import {
  truncateId,
  explorerContractUrl,
  validateWebhookUrl,
} from '@/lib/stellar'
import {
  generateWebhookSecret,
  rotateWebhookSecret,
  finishWebhookRotation,
  isWebhookRotationActive,
  getWebhookRotationRemainingMs,
} from '@/lib/webhookSignature'
import { MAX_LABEL_LENGTH } from '@/lib/importSchema'
import {
  getWalletNetwork,
  networkMismatchWarning,
  readFreighterConnection,
} from '@/lib/freighter'
import { formatDate, formatRelativeTime, formatRuleAccessibleName, formatRuleSummary } from '@/lib/format'
import { useAnalytics } from '@/lib/useAnalytics'
import { useNow } from '@/hooks/useNow'
import { useToast } from '@/components/ToastProvider'
import NetworkBadge from '@/components/NetworkBadge'
import NetworkEditField from '@/components/NetworkEditField'
import ContractVerification, {
  type CheckState,
} from '@/components/ContractVerification'
import { deploymentBlocksSave } from '@/lib/contractExists'
import AlertRuleBadge from '@/components/AlertRuleBadge'
import WebhookLog from '@/components/WebhookLog'
import WebhookTestButton from '@/components/WebhookTestButton'
import WebhookHeadersField from '@/components/WebhookHeadersField'
import { maskWebhookHeaderValue } from '@/lib/webhookHeaders'
import { activePreviousSecret } from '@/lib/webhookSignature'
import RuleBuilder from '@/components/RuleBuilder'
import CopyButton from '@/components/CopyButton'
import NotificationToggle from '@/components/NotificationToggle'
import Modal from '@/components/Modal'
import { notifyNewAlerts } from '@/lib/notifications'
import { useAlertSync } from '@/hooks/useAlertSync'

/** Shows scheme and host only, so path tokens in webhook URLs stay hidden. */
function maskWebhookUrl(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname === '/' && !u.search ? u.origin : `${u.origin}/…`
  } catch {
    return url
  }
}

export default function ContractDetailPage({
  params,
}: {
  params: { id: string }
}) {
  const router = useRouter()
  const { trackEvent } = useAnalytics()
  const { showToast } = useToast()
  const now = useNow(60_000)
  const [contract, setContract] = useState<WatchedContract | null>(null)
  const [alerts, setAlerts] = useState<AlertPayload[]>([])
  const [mounted, setMounted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [apiError, setApiError] = useState<string | null>(null)
  const [contractNotFound, setContractNotFound] = useState(false)
  const [showDelete, setShowDelete] = useState(false)
  const [showEditRules, setShowEditRules] = useState(false)
  const [editedRules, setEditedRules] = useState<AlertRule[]>([])
  const [rulesError, setRulesError] = useState<string | null>(null)
  const [hasUnfinishedRule, setHasUnfinishedRule] = useState(false)
  const [isEditingRule, setIsEditingRule] = useState(false)
  const [unfinishedRuleConfirmed, setUnfinishedRuleConfirmed] = useState(false)
  const [showUnsavedWarning, setShowUnsavedWarning] = useState(false)
  const [conflict, setConflict] = useState<{
    local: WatchedContract
    server: WatchedContract
    source: 'rules' | 'metadata' | 'toggle'
  } | null>(null)
  const [showConflictCompare, setShowConflictCompare] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // Tracks in-flight saves so a delete can wait for them to settle first.
  const inFlightSaves = useRef<Set<Promise<unknown>>>(new Set())

  // Metadata editing state
  const [showEditMetadata, setShowEditMetadata] = useState(false)
  const [editedLabel, setEditedLabel] = useState('')
  const [editedWebhookUrl, setEditedWebhookUrl] = useState('')
  const [editedNetwork, setEditedNetwork] =
    useState<WatchedContract['network']>('testnet')
  const [editedWebhookSecret, setEditedWebhookSecret] = useState('')
  // The secret the contract had when the edit form was opened, so a rotated
  // value can be detected and saved as a grace-period rotation.
  const [originalWebhookSecret, setOriginalWebhookSecret] = useState('')
  const [editedWebhookHeaders, setEditedWebhookHeaders] = useState<Record<string, string>>({})
  const [editedWebhookHeadersValid, setEditedWebhookHeadersValid] = useState(true)
  const [editedWebhookFormat, setEditedWebhookFormat] = useState<WebhookFormat>('json')
  // Re-keys the header editor so it re-reads the stored headers on each open.
  const [metadataFormKey, setMetadataFormKey] = useState(0)
  const [metadataError, setMetadataError] = useState<string | null>(null)
  const [metadataWarning, setMetadataWarning] = useState<string | null>(null)
  const [editedLabelWarning, setEditedLabelWarning] = useState<string | null>(
    null
  )
  const [verificationStatus, setVerificationStatus] =
    useState<CheckState>('idle')
  const [verificationReason, setVerificationReason] = useState<string | null>(
    null
  )
  const [verificationLiveUntil, setVerificationLiveUntil] = useState<
    number | null
  >(null)
  const [verificationOverridden, setVerificationOverridden] = useState(false)

  const [walletNetworkMismatch, setWalletNetworkMismatch] = useState<
    string | null
  >(null)

  const sync = useAlertSync(
    contract?.contract_id,
    contract?.network,
    (fresh) => {
      setAlerts(getAlerts(contract?.contract_id ?? params.id))
      notifyNewAlerts(
        fresh,
        contract?.label ?? params.id,
        `/contracts/${params.id}`,
        contract?.network
      )
    }
  )

  useEffect(() => {
    let cancelled = false
    const c = getContract(params.id)
    if (c) {
      setContract(c)
      setAlerts(getAlerts(c.contract_id))
      setMounted(true)
      return
    }

    setLoading(true)
    setApiError(null)
    setContractNotFound(false)
    setMounted(true)

    refreshContracts()
      .then((res) => {
        if (cancelled) return
        const remote = res.contracts.find((item) => item.id === params.id) ?? getContract(params.id)
        if (remote) {
          setContract(remote)
          setAlerts(getAlerts(remote.contract_id))
        } else if (res.error) {
          setApiError(res.error)
        } else {
          setContractNotFound(true)
        }
      })
      .catch(() => {
        if (cancelled) return
        setApiError('Failed to reach the API')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [params.id])

  useEffect(() => {
    async function checkWalletNetwork() {
      if (typeof window === 'undefined' || !contract) return
      try {
        // null: extension unreachable; no publicKey: locked or not approved.
        const connection = await readFreighterConnection()
        if (!connection?.publicKey) {
          setWalletNetworkMismatch(null)
          return
        }
        const walletNetwork = await getWalletNetwork()
        setWalletNetworkMismatch(
          walletNetwork
            ? networkMismatchWarning(walletNetwork, contract.network)
            : null
        )
      } catch {
        setWalletNetworkMismatch(null)
      }
    }

    void checkWalletNetwork()

    const onSync = () => {
      if (!document.hidden) void checkWalletNetwork()
    }
    window.addEventListener('focus', onSync)
    document.addEventListener('visibilitychange', onSync)
    return () => {
      window.removeEventListener('focus', onSync)
      document.removeEventListener('visibilitychange', onSync)
    }
  }, [contract])

  const lastPersistError = useRef<string | undefined>(undefined)

  /**
   * Saves locally and syncs. Returns false when local storage failed or the
   * server reported a conflicting edit (409/412), in which case the caller
   * should surface the conflict dialog instead of overwriting.
   */
  async function persist(
    updated: WatchedContract,
    source: 'rules' | 'metadata' | 'toggle' = 'toggle'
  ): Promise<boolean> {
    lastPersistError.current = undefined
    const run = syncSaveContract(updated, false)
    inFlightSaves.current.add(run)
    let result
    try {
      result = await run
    } finally {
      inFlightSaves.current.delete(run)
    }
    if (!result.localSaved) {
      lastPersistError.current = result.error
      return false
    }
    if (isConflictError(result)) {
      const server = (result as { server?: WatchedContract }).server
      if (server) {
        setConflict({ local: updated, server, source })
        return false
      }
    }
    if (!result.ok) showToast(result.error || 'API Sync Error', 'error')
    return true
  }

  /** Resolves a conflict by keeping the local version and forcing the save. */
  async function resolveKeepMine() {
    if (!conflict) return
    const { local } = conflict
    setConflict(null)
    setShowConflictCompare(false)
    const run = syncSaveContract(local, true)
    inFlightSaves.current.add(run)
    try {
      const result = await run
      if (!result.localSaved) {
        showToast('Could not save: browser storage is full', 'error')
        return
      }
      if (!result.ok) {
        showToast(result.error || 'API Sync Error', 'error')
        return
      }
      setContract(local)
      setShowEditRules(false)
      setShowEditMetadata(false)
    } finally {
      inFlightSaves.current.delete(run)
    }
  }

  /** Resolves a conflict by discarding local edits and taking the server copy. */
  function resolveTakeServer() {
    if (!conflict) return
    const { server } = conflict
    setConflict(null)
    setShowConflictCompare(false)
    setContract(server)
    setShowEditRules(false)
    setShowEditMetadata(false)
    showToast('Loaded the latest version from the server', 'info')
  }

  async function handleDelete() {
    if (deleting) return
    setDeleting(true)
    try {
      // Wait for any running create/save so the delete is not processed first.
      if (inFlightSaves.current.size > 0) {
        await Promise.allSettled(Array.from(inFlightSaves.current))
      }
      const result = await syncDeleteContract(params.id)
      if (!result.ok) {
        showToast('Could not delete contract on the server', 'error')
        return
      }
      trackEvent('contract_deleted', { contractId: params.id })
      router.push('/contracts')
      showToast('Contract deleted', 'success')
    } catch {
      showToast('Could not delete contract on the server', 'error')
    } finally {
      setDeleting(false)
    }
  }

  function handleDuplicate() {
    if (!contract) return
    try {
      const headerNames = Object.keys(contract.webhook_headers ?? {})
      sessionStorage.setItem(
        DUPLICATE_CONTRACT_KEY,
        JSON.stringify({
          label: `${contract.label} (copy)`,
          webhook_url: contract.webhook_url,
          webhook_format: contract.webhook_format,
          ...(headerNames.length > 0
            ? { webhook_header_names: headerNames }
            : {}),
          rules: contract.rules,
        })
      )
    } catch {
      // sessionStorage may be unavailable; still navigate to the new contract page
    }
    router.push('/contracts/new')
  }

  function openEditRules() {
    setEditedRules(contract!.rules)
    setRulesError(null)
    setShowEditRules(true)
    trackEvent('rule_edit_opened', {
      contractId: params.id,
      ruleCount: contract!.rules.length,
    })
  }

  async function saveRules() {
    if (hasUnfinishedRule && !unfinishedRuleConfirmed) {
      setRulesError(
        isEditingRule
          ? 'You have a rule being edited. Update or cancel it before saving, or click Save again to discard it.'
          : 'You have an unfinished rule. Add or clear it before saving, or click Save again to discard it.'
      )
      setUnfinishedRuleConfirmed(true)
      return
    }
    if (editedRules.length === 0) {
      setRulesError('Add at least one rule')
      return
    }
    const latest = getContract(params.id) ?? contract!
    if (JSON.stringify(latest.rules) !== JSON.stringify(contract!.rules)) {
      showToast(
        'Rules were updated elsewhere since you opened this form; saving your changes.',
        'info'
      )
    }
    const updated = { ...latest, rules: editedRules, updated_at: Date.now() }
    if (!(await persist(updated, 'rules'))) {
      if (!conflict) {
        setRulesError(
          lastPersistError.current ||
            'Could not save: browser storage is full or conflict occurred'
        )
      }
      return
    }
    setContract(updated)
    setShowEditRules(false)
    trackEvent('rule_edit_saved', {
      contractId: params.id,
      ruleCount: editedRules.length,
    })
  }

  async function toggleRule(index: number) {
    const latest = getContract(params.id) ?? contract!
    const rules = latest.rules.map((r, i) =>
      i === index ? { ...r, enabled: !isRuleEnabled(r) } : r
    )
    const updated = { ...latest, rules, updated_at: Date.now() }
    if (await persist(updated, 'toggle')) setContract(updated)
  }

  async function toggleContractPause() {
    const latest = getContract(params.id) ?? contract!
    const isEnabled = latest.enabled ?? true
    const updated = {
      ...latest,
      enabled: !isEnabled,
      updated_at: Date.now(),
    }
    if (!(await persist(updated, 'toggle'))) return
    setContract(updated)
    trackEvent(updated.enabled ? 'contract_resumed' : 'contract_paused', {
      contractId: params.id,
    })
  }

  function hasUnsavedRuleChanges(): boolean {
    return (
      hasUnfinishedRule ||
      JSON.stringify(editedRules) !== JSON.stringify(contract?.rules ?? [])
    )
  }

  function handleCancelEdit() {
    if (hasUnsavedRuleChanges()) {
      setShowUnsavedWarning(true)
    } else {
      trackEvent('rule_edit_cancelled', { contractId: params.id })
      setShowEditRules(false)
    }
  }

  function confirmDiscard() {
    setShowUnsavedWarning(false)
    if (showEditRules)
      trackEvent('rule_edit_cancelled', { contractId: params.id })
    setShowEditRules(false)
    setShowEditMetadata(false)
  }

  function openEditMetadata() {
    setEditedLabel(contract!.label)
    setEditedWebhookUrl(contract!.webhook_url)
    setEditedNetwork(contract!.network)
    setEditedWebhookSecret(contract!.webhook_secret ?? '')
    setOriginalWebhookSecret(contract!.webhook_secret ?? '')
    setEditedWebhookHeaders(contract!.webhook_headers ?? {})
    setEditedWebhookHeadersValid(true)
    setEditedWebhookFormat(contract!.webhook_format ?? 'json')
    setMetadataFormKey((key) => key + 1)
    setMetadataError(null)
    setMetadataWarning(null)
    setEditedLabelWarning(null)
    setVerificationStatus('idle')
    setVerificationReason(null)
    setVerificationLiveUntil(null)
    setVerificationOverridden(false)
    setShowEditMetadata(true)
    trackEvent('metadata_edit_opened', { contractId: params.id })
  }

  async function saveMetadata() {
    const trimmedLabel = editedLabel.trim()
    const trimmedWebhookUrl = editedWebhookUrl.trim()

    if (!trimmedLabel) {
      setMetadataError('Label is required')
      return
    }
    if (trimmedLabel.length > MAX_LABEL_LENGTH) {
      setMetadataError(`Label must be ${MAX_LABEL_LENGTH} characters or less`)
      return
    }
    if (!trimmedWebhookUrl) {
      setMetadataError('Webhook URL is required')
      return
    }
    if (!editedWebhookHeadersValid) {
      setMetadataError('Fix the invalid webhook headers before saving')
      return
    }

    const urlResult = validateWebhookUrl(trimmedWebhookUrl, editedNetwork)
    if (!urlResult.valid) {
      setMetadataWarning(null)
      setMetadataError(urlResult.message)
      return
    }
    setMetadataWarning(urlResult.warning ? urlResult.message : null)
    setMetadataError(null)

    const networkChanged = editedNetwork !== contract!.network
    if (
      networkChanged &&
      getContracts().some(
        (c) =>
          c.id !== contract!.id &&
          c.contract_id === contract!.contract_id &&
          c.network === editedNetwork
      )
    ) {
      setMetadataError(
        'A contract with this ID already exists on the selected network'
      )
      return
    }

    // Switching network deletes the old network's alert history, so require the
    // contract to be found on the new one (or an explicit override) first.
    if (networkChanged) {
      if (verificationStatus === 'checking') {
        setMetadataError(
          'Still checking the deployment on the selected network. Try again in a moment.'
        )
        return
      }
      if (deploymentBlocksSave(verificationStatus, verificationOverridden)) {
        setMetadataError(
          `Contract not found on ${editedNetwork}. Tick the override to save anyway.`
        )
        return
      }
    }

    const trimmedSecret = editedWebhookSecret.trim()
    const secretRotated =
      trimmedSecret !== '' && trimmedSecret !== originalWebhookSecret

    let updated: WatchedContract = {
      ...contract!,
    const latest = getContract(params.id) ?? contract!
    const metadataChangedElsewhere =
      latest.label !== contract!.label ||
      latest.webhook_url !== contract!.webhook_url ||
      latest.network !== contract!.network ||
      latest.webhook_secret !== contract!.webhook_secret ||
      JSON.stringify(latest.webhook_headers) !==
        JSON.stringify(contract!.webhook_headers) ||
      latest.webhook_format !== contract!.webhook_format
    if (metadataChangedElsewhere) {
      showToast(
        'Contract details were updated elsewhere since you opened this form; saving your changes.',
        'info'
      )
    }

    const updated: WatchedContract = {
      ...latest,
      label: trimmedLabel,
      webhook_url: trimmedWebhookUrl,
      network: editedNetwork,
      webhook_secret: trimmedSecret || undefined,
      webhook_headers:
        Object.keys(editedWebhookHeaders).length > 0 ? editedWebhookHeaders : undefined,
      webhook_format: editedWebhookFormat === 'json' ? undefined : editedWebhookFormat,
      updated_at: Date.now(),
    }

    // Rotating keeps the previous secret valid for a grace period so receivers
    // have time to switch over instead of failing immediately.
    if (secretRotated) {
      updated = rotateWebhookSecret(updated, trimmedSecret)
    }

    if (!(await persist(updated, 'metadata'))) {
      if (!conflict) {
        setMetadataError(
          lastPersistError.current ||
            'Could not save: browser storage is full or conflict occurred'
        )
      }
      return
    }

    // Alerts are keyed by network; history for the old network no longer applies.
    if (networkChanged) {
      deleteAlertsByNetwork(contract!.contract_id, contract!.network)
      setAlerts([])
      trackEvent('network_switched', {
        contractId: params.id,
        network: editedNetwork,
      })
    }

    setContract(updated)
    setShowEditMetadata(false)
    trackEvent('metadata_edit_saved', { contractId: params.id })
  }

  async function handleFinishRotation() {
    if (!contract || !isWebhookRotationActive(contract)) return
    const updated = finishWebhookRotation(contract)
    if (!(await persist(updated, 'metadata'))) return
    setContract(updated)
    showToast('Webhook secret rotation finished', 'success')
  }

  function hasMetadataChanges(): boolean {
    return (
      editedLabel !== contract?.label ||
      editedWebhookUrl !== contract?.webhook_url ||
      editedNetwork !== contract?.network ||
      editedWebhookSecret !== (contract?.webhook_secret ?? '') ||
      JSON.stringify(editedWebhookHeaders) !== JSON.stringify(contract?.webhook_headers ?? {}) ||
      editedWebhookFormat !== (contract?.webhook_format ?? 'json')
    )
  }

  function handleCancelMetadataEdit() {
    if (hasMetadataChanges()) {
      setShowUnsavedWarning(true)
    } else {
      setShowEditMetadata(false)
    }
  }

  if (!mounted) return null

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-3" role="status" aria-live="polite">
          <div className="flex justify-center">
            <svg
              className="w-8 h-8 text-indigo-400 animate-spin"
              fill="none"
              viewBox="0 0 24 24"
            >
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
              />
            </svg>
          </div>
          <p className="text-sm text-zinc-400">Loading contract…</p>
        </div>
      </div>
    )
  }

  if (apiError) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-4 max-w-sm">
          <div className="flex justify-center">
            <svg
              className="w-16 h-16 text-amber-500/80"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-zinc-100">
            Unable to Reach Server
          </h2>
          <p className="text-sm text-zinc-400">
            Could not load this contract because the API is currently unreachable.
          </p>
          <button
            onClick={() => router.push('/contracts')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white transition-colors"
          >
            Back to Contracts
          </button>
        </div>
      </div>
    )
  }

  if (contractNotFound) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-4 max-w-sm">
          <div className="flex justify-center">
            <svg
              className="w-16 h-16 text-zinc-600"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-zinc-100">
            Contract Not Found
          </h2>
          <p className="text-sm text-zinc-400">
            The contract you&apos;re looking for doesn&apos;t exist or has been
            deleted.
          </p>
          <button
            onClick={() => router.push('/contracts')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white transition-colors"
          >
            <svg
              className="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M10 19l-7-7m0 0l7-7m-7 7h18"
              />
            </svg>
            Back to Contracts
          </button>
        </div>
      </div>
    )
  }

  if (!contract) return null

  const isEnabled = contract.enabled ?? true
  // Test deliveries simulate the first enabled rule.
  const testRule =
    contract.rules.find((r) => isRuleEnabled(r)) ?? contract.rules[0]

  return (
    <div className="space-y-8 max-w-4xl">
      {walletNetworkMismatch && (
        <div
          data-testid="network-mismatch-banner"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-300 flex items-center gap-2"
        >
          <svg
            className="w-5 h-5 flex-shrink-0 text-amber-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          <span>{walletNetworkMismatch}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-bold text-zinc-100">
              {contract.label}
            </h1>
            <NetworkBadge network={contract.network} />
          </div>
          <div className="flex items-center gap-2">
            <a
              href={explorerContractUrl(contract.network, contract.contract_id)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-mono text-indigo-400 hover:text-indigo-300 transition-colors break-all"
            >
              {truncateId(contract.contract_id, 12)}
            </a>
            <CopyButton text={contract.contract_id} />
          </div>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
          {/* Pause/Resume Switch */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900">
            <span className="text-sm text-zinc-300 min-w-[3rem]">
              {isEnabled ? 'Active' : 'Paused'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={isEnabled}
              aria-label={isEnabled ? 'Pause contract' : 'Resume contract'}
              onClick={toggleContractPause}
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 focus:ring-offset-zinc-900 ${
                isEnabled ? 'bg-indigo-500' : 'bg-zinc-600'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  isEnabled ? 'translate-x-4' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <button
            onClick={openEditMetadata}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
          >
            Edit Metadata
          </button>
          <button
            onClick={openEditRules}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
          >
            Edit Rules
          </button>
          <button
            onClick={handleDuplicate}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
          >
            Duplicate
          </button>
          <button
            onClick={() => setShowDelete(true)}
            className="px-3 py-1.5 rounded-lg border border-red-900/50 hover:border-red-700 text-sm text-red-400 hover:text-red-300 transition-colors"
          >
            Delete
          </button>
        </div>
      </div>

      {/* Edit Details Modal */}
      <Modal
        open={showEditMetadata}
        onClose={handleCancelMetadataEdit}
        title="Edit Details"
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="edit-label" className="text-sm text-zinc-400">
              Label
            </label>
            <input
              id="edit-label"
              value={editedLabel}
              onChange={(e) => {
                const val = e.target.value
                setEditedLabel(val)
                const trimmed = val.trim().toLowerCase()
                if (
                  trimmed &&
                  getContracts().some(
                    (c) =>
                      c.id !== contract.id &&
                      c.label.trim().toLowerCase() === trimmed
                  )
                ) {
                  setEditedLabelWarning(
                    'A contract with this label already exists'
                  )
                } else {
                  setEditedLabelWarning(null)
                }
              }}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
            {editedLabelWarning && (
              <p className="text-xs text-amber-400">{editedLabelWarning}</p>
            )}
          </div>

          <div className="space-y-1">
            <label htmlFor="edit-webhook-url" className="text-sm text-zinc-400">
              Webhook URL
            </label>
            <input
              id="edit-webhook-url"
              value={editedWebhookUrl}
              onChange={(e) => setEditedWebhookUrl(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="edit-webhook-secret"
              className="text-sm text-zinc-400"
            >
              Webhook Signing Secret
            </label>
            <div className="flex items-center gap-2">
              <input
                id="edit-webhook-secret"
                type="password"
                autoComplete="off"
                value={editedWebhookSecret}
                onChange={(e) => setEditedWebhookSecret(e.target.value)}
                placeholder="No secret set"
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              />
              <button
                type="button"
                onClick={() => setEditedWebhookSecret(generateWebhookSecret())}
                className="px-3 py-1.5 rounded-lg border border-zinc-700 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
              >
                {editedWebhookSecret ? 'Rotate' : 'Generate'}
              </button>
              <CopyButton
                text={editedWebhookSecret}
                disabled={!editedWebhookSecret}
                aria-label="Copy webhook secret"
              />
            </div>
          </div>

          <WebhookFormatField
            id="edit-contract-format"
            format={editedWebhookFormat}
            suggestedFormat={suggestWebhookFormat(editedWebhookUrl)}
            onChange={setEditedWebhookFormat}
          />

          <WebhookHeadersField
            key={metadataFormKey}
            idPrefix="edit-contract"
            headers={editedWebhookHeaders}
            onChange={setEditedWebhookHeaders}
            onValidityChange={setEditedWebhookHeadersValid}
          />

          <NetworkEditField
            currentNetwork={editedNetwork}
            onNetworkChange={(network) => {
              setEditedNetwork(network)
              // Drop the previous network's result until the new check reports.
              setVerificationStatus('idle')
              setVerificationOverridden(false)
            }}
            checkDuplicate={(network) =>
              getContracts().some(
                (c) =>
                  c.id !== contract.id &&
                  c.contract_id === contract.contract_id &&
                  c.network === network
              )
            }
          />

          {editedNetwork !== contract.network && (
            <ContractVerification
              network={editedNetwork}
              contractId={contract.contract_id}
              status={verificationStatus}
              reason={verificationReason}
              liveUntilLedgerSeq={verificationLiveUntil}
              onStatusChange={(status, reason, liveUntil) => {
                setVerificationStatus(status)
                setVerificationReason(reason ?? null)
                setVerificationLiveUntil(liveUntil ?? null)
              }}
              overridden={verificationOverridden}
              onOverrideChange={setVerificationOverridden}
            />
          )}

          {metadataWarning && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-sm text-amber-300">
              <span>{metadataWarning}</span>
              <button
                type="button"
                onClick={() => setMetadataWarning(null)}
                aria-label="Dismiss warning"
                className="text-amber-400 hover:text-amber-200"
              >
                ×
              </button>
            </div>
          )}
          {metadataError && (
            <p className="text-sm text-red-400">{metadataError}</p>
          )}

          <div className="flex flex-wrap items-start justify-between gap-2 pt-2">
            <WebhookTestButton
              url={editedWebhookUrl}
              contractId={contract.contract_id}
              network={editedNetwork}
              rule={testRule}
              secret={editedWebhookSecret}
              previousSecret={activePreviousSecret(contract)}
              headers={editedWebhookHeaders}
              format={editedWebhookFormat}
            />
            <div className="flex gap-2">
              <button
                onClick={handleCancelMetadataEdit}
                className="px-3 py-1.5 rounded-lg border border-zinc-700 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={saveMetadata}
                disabled={!editedWebhookHeadersValid}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Edit Rules Modal */}
      <Modal open={showEditRules} onClose={handleCancelEdit} title="Edit Rules">
        <div className="space-y-4">
          <RuleBuilder
            rules={editedRules}
            onChange={setEditedRules}
            onDraftStateChange={(unfinished, editing) => {
              setHasUnfinishedRule(unfinished)
              setIsEditingRule(editing)
              if (!unfinished) setUnfinishedRuleConfirmed(false)
            }}
          />
          {rulesError && <p className="text-sm text-red-400">{rulesError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={handleCancelEdit}
              className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={saveRules}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white transition-colors"
            >
              Save
            </button>
          </div>
        </div>
      </Modal>

      {/* Conflict Resolution Modal */}
      <Modal
        open={conflict !== null}
        onClose={() => {
          setConflict(null)
          setShowConflictCompare(false)
        }}
        title="This contract was changed elsewhere"
      >
        {conflict && (
          <div className="space-y-4">
            <p className="text-sm text-zinc-400">
              Another device saved a newer version of this contract while you
              were editing. Choose which version to keep.
            </p>
            {showConflictCompare && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-zinc-700 bg-zinc-950 p-3 space-y-1">
                  <p className="font-semibold text-zinc-300">Your version</p>
                  <p className="text-zinc-400">Label: {conflict.local.label}</p>
                  <p className="text-zinc-400">
                    Rules: {conflict.local.rules.length}
                  </p>
                  <p className="text-zinc-400">
                    Enabled: {conflict.local.enabled === false ? 'No' : 'Yes'}
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-700 bg-zinc-950 p-3 space-y-1">
                  <p className="font-semibold text-zinc-300">Server version</p>
                  <p className="text-zinc-400">Label: {conflict.server.label}</p>
                  <p className="text-zinc-400">
                    Rules: {conflict.server.rules.length}
                  </p>
                  <p className="text-zinc-400">
                    Enabled: {conflict.server.enabled === false ? 'No' : 'Yes'}
                  </p>
                </div>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                onClick={() => setShowConflictCompare((v) => !v)}
                className="px-3 py-1.5 rounded-lg border border-zinc-700 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
              >
                {showConflictCompare ? 'Hide comparison' : 'Compare both'}
              </button>
              <button
                onClick={resolveTakeServer}
                className="px-3 py-1.5 rounded-lg border border-zinc-700 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
              >
                Take server version
              </button>
              <button
                onClick={resolveKeepMine}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white transition-colors"
              >
                Keep my version
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Unsaved Changes Modal */}
      <Modal
        open={showUnsavedWarning}
        onClose={() => setShowUnsavedWarning(false)}
        title="Discard unsaved changes?"
        destructive
      >
        <div className="space-y-4">
          <p className="text-sm text-zinc-400">Your changes will be lost.</p>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowUnsavedWarning(false)}
              className="px-3 py-1.5 rounded-lg border border-zinc-700 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
            >
              Keep editing
            </button>
            <button
              onClick={confirmDiscard}
              className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-sm font-medium text-white transition-colors"
            >
              Discard
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete Modal */}
      <Modal
        open={showDelete}
        onClose={() => setShowDelete(false)}
        title="Delete Contract"
        destructive
      >
        <div className="space-y-4">
          <p className="text-sm text-zinc-400">
            Are you sure you want to delete{' '}
            <span className="font-medium text-zinc-200">{contract.label}</span>?
            This removes the contract and its alert history and cannot be
            undone.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={() => setShowDelete(false)}
              className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-sm text-zinc-300 hover:text-zinc-100 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleDelete}
              disabled={deleting}
              className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-sm font-medium text-white transition-colors disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Registered card */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-zinc-300">Registered</h2>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-zinc-500">Registered</dt>
            <dd className="text-zinc-200">{formatDate(contract.created_at)}</dd>
          </div>
          {contract.updated_at &&
            contract.updated_at !== contract.created_at && (
              <div>
                <dt className="text-zinc-500">Last modified</dt>
                <dd className="text-zinc-200">
                  {formatDate(contract.updated_at)}
                </dd>
              </div>
            )}
        </dl>
      </div>

      {/* Rules */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-300">Alert Rules</h2>
          <span className="text-xs text-zinc-500">
            {contract.rules.length} rule{contract.rules.length === 1 ? '' : 's'}
          </span>
        </div>
        {contract.rules.length === 0 ? (
          <p className="text-sm text-zinc-500">No rules configured.</p>
        ) : (
          <ul className="space-y-2">
            {contract.rules.map((rule, i) => (
              <li
                key={i}
                data-testid="active-rule"
                className={`flex items-center justify-between bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 ${isRuleEnabled(rule) ? '' : 'opacity-50'}`}
              >
                <div className="flex items-center gap-2">
                  <AlertRuleBadge type={rule.type} />
                  {formatRuleSummary(rule) && (
                    <span className="text-xs font-mono text-zinc-400">
                      {formatRuleSummary(rule)}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isRuleEnabled(rule)}
                  aria-label={`${isRuleEnabled(rule) ? 'Disable' : 'Enable'} ${formatRuleAccessibleName(rule)}`}
                  aria-label={
                    isRuleEnabled(rule) ? 'Disable rule' : 'Enable rule'
                  }
                  onClick={() => toggleRule(i)}
                  className="text-xs text-zinc-400 hover:text-zinc-100"
                >
                  {isRuleEnabled(rule) ? 'On' : 'Off'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Webhook */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-zinc-300">Webhook</h2>
        <div className="flex items-center gap-2">
          <span className="text-sm font-mono text-zinc-400 break-all">
            {maskWebhookUrl(contract.webhook_url)}
          </span>
          <CopyButton text={contract.webhook_url} />
        </div>
        <p className="text-xs text-zinc-500">
          Format: {WEBHOOK_FORMAT_LABELS[contract.webhook_format ?? 'json']}
        </p>
        {Object.keys(contract.webhook_headers ?? {}).length > 0 && (
          <ul aria-label="Custom webhook headers" className="space-y-1 text-xs font-mono text-zinc-400">
            {Object.entries(contract.webhook_headers ?? {}).map(([name, value]) => (
              <li key={name}>
                {name}: {maskWebhookHeaderValue(value)}
              </li>
            ))}
          </ul>
        )}
        {isWebhookRotationActive(contract) && (
          <div
            data-testid="webhook-rotation-banner"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300 flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              Secret rotation in progress — previous secret still accepted for{' '}
              {formatRelativeTime(
                now + getWebhookRotationRemainingMs(contract, now),
                now
              )}
              .
            </span>
            <button
              type="button"
              onClick={handleFinishRotation}
              className="px-3 py-1.5 rounded-lg border border-amber-500/40 hover:border-amber-400 text-amber-200 hover:text-amber-100 transition-colors"
            >
              Finish rotation
            </button>
          </div>
        )}
        <WebhookTestButton
          url={contract.webhook_url}
          contractId={contract.contract_id}
          network={contract.network}
          rule={testRule}
          secret={contract.webhook_secret}
          previousSecret={activePreviousSecret(contract)}
          headers={contract.webhook_headers}
          format={contract.webhook_format}
        />
      </div>

      {/* Alerts */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
            <h2 className="text-lg font-semibold text-zinc-100">Alerts</h2>
            {sync.enabled && (
              <div className="flex items-center gap-2 text-xs bg-zinc-900/50 px-3 py-1.5 rounded-lg border border-zinc-800">
                {sync.live ? (
                  <span
                    className="text-emerald-400 flex items-center gap-1.5"
                    data-testid="sync-status-live"
                  >
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                    </span>
                    Live · synced{' '}
                    {sync.lastSync
                      ? formatRelativeTime(sync.lastSync, now)
                      : 'just now'}
                  </span>
                ) : (
                  <span
                    className="text-red-400 flex items-center gap-1"
                    data-testid="sync-status-error"
                  >
                    <svg
                      className="w-3 h-3"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                      />
                    </svg>
                    Sync failing
                  </span>
                )}
                <div className="w-px h-3 bg-zinc-700 mx-1"></div>
                <button
                  onClick={sync.syncNow}
                  className="text-zinc-400 hover:text-zinc-200 transition-colors font-medium"
                  data-testid="sync-now-button"
                >
                  Sync now
                </button>
              </div>
            )}
          </div>
          <NotificationToggle />
        </div>

        {alerts.length >= getMaxAlertsPerContract() && (
          <p className="text-xs text-amber-400">
            This contract has reached the alert cap ({getMaxAlertsPerContract()}). Older
            alerts are being dropped as new ones arrive; raise the cap in Settings to keep
            more history.
          </p>
        )}
        <WebhookLog alerts={alerts} network={contract.network} />
      </div>
    </div>
  )
}
