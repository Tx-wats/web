/**
 * Alert History JSON and CSV Export (#460)
 */
export interface AlertExportRecord {
  id: string
  contractId: string
  contractLabel?: string
  network: string
  topic: string
  timestamp: string
  status: string
  isTest?: boolean
  deliveryStatus?: string
  asset?: string
  amount?: string | number
}

const INVALID_TIMESTAMP_FALLBACK = 'Invalid timestamp'

/**
 * Safely convert a timestamp value to an ISO string.
 * Returns a fallback string instead of throwing a RangeError when the
 * timestamp cannot be converted to a valid Date (e.g. out-of-range values).
 */
export function safeToIsoString(value: unknown): string {
  if (value === null || value === undefined) return INVALID_TIMESTAMP_FALLBACK
  if (typeof value === 'string' && value.trim() === '') return INVALID_TIMESTAMP_FALLBACK
  const date = value instanceof Date ? value : new Date(value as string | number)
  if (Number.isNaN(date.getTime())) return INVALID_TIMESTAMP_FALLBACK
  try {
    return date.toISOString()
  } catch {
    return INVALID_TIMESTAMP_FALLBACK
  }
}

function sanitizeTimestamp(timestamp: unknown): string {
  if (typeof timestamp === 'string') {
    const trimmed = timestamp.trim()
    if (trimmed === '') return INVALID_TIMESTAMP_FALLBACK
    const date = new Date(trimmed)
    if (Number.isNaN(date.getTime())) return trimmed
    try {
      date.toISOString()
      return trimmed
    } catch {
      return INVALID_TIMESTAMP_FALLBACK
    }
  }
  return safeToIsoString(timestamp)
}

export function exportAlertsAsJson(alerts: AlertExportRecord[]): string {
  const safeAlerts = alerts.map((a) => ({
    ...a,
    timestamp: sanitizeTimestamp(a.timestamp),
  }))
  return JSON.stringify(safeAlerts, null, 2)
}

export function exportAlertsAsCsv(alerts: AlertExportRecord[]): string {
  const headers = [
    'id',
    'contractLabel',
    'contractId',
    'network',
    'topic',
    'timestamp',
    'status',
    'is_test',
    'deliveryStatus',
    'asset',
    'amount',
  ]
  const rows = alerts.map((a) =>
    [
      a.id,
      a.contractLabel ?? '',
      a.contractId,
      a.network,
      a.topic,
      sanitizeTimestamp(a.timestamp),
      a.status,
      a.isTest === undefined ? '' : String(a.isTest),
      a.deliveryStatus ?? '',
      a.asset ?? '',
      a.amount === undefined ? '' : String(a.amount),
    ]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(',')
  )
  return '\uFEFF' + [headers.join(','), ...rows].join('\n')
}