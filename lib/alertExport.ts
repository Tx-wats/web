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

export function exportAlertsAsJson(alerts: AlertExportRecord[]): string {
  return JSON.stringify(alerts, null, 2)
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
      a.timestamp,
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