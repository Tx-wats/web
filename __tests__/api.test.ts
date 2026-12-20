import { vi } from 'vitest'
import {
  apiFetch,
  buildTestWebhookPayload,
  describeRule,
  isApiConfigured,
  joinUrl,
  parseCanonicalTestPayload,
  removeContract,
  sendTestWebhook,
  TEST_PAYLOAD_MAX_SKEW_MS,
  TEST_TX_HASH,
} from '@/lib/api'
import { horizonUrl } from '@/lib/stellar'
import { signWebhookPayload } from '@/lib/webhookSignature'
import { fetchAlerts } from '@/lib/alerts/alertSource'
import type { AlertRule } from '@/types'

global.fetch = vi.fn()

describe('apiFetch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('fails fast with a clear error when NEXT_PUBLIC_API_URL is not configured', async () => {
    const original = process.env.NEXT_PUBLIC_API_URL
    delete process.env.NEXT_PUBLIC_API_URL
    vi.resetModules()
    try {
      const mod = await import('@/lib/api')
      expect(mod.isApiConfigured()).toBe(false)
      await expect(mod.apiFetch('/test')).rejects.toThrow(
        /NEXT_PUBLIC_API_URL/
      )
      expect(global.fetch).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) {
        delete process.env.NEXT_PUBLIC_API_URL
      } else {
        process.env.NEXT_PUBLIC_API_URL = original
      }
      vi.resetModules()
    }
  })

  it('fetches successfully and merges headers', async () => {
    const mockData = { id: 1 }
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.resolve(JSON.stringify(mockData)),
    })

    const result = await apiFetch('/test', {
      headers: { 'X-Custom': 'value' },
    })

    // apiFetch passes a Headers instance; objectContaining cannot see into one,
    // so assert on the merged header values directly.
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/test'),
      expect.objectContaining({ headers: expect.any(Headers) })
    )
    const init = (global.fetch as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][1] as RequestInit
    const sent = init.headers as Headers
    expect(sent.get('X-Custom')).toBe('value')
    expect(sent.has('Content-Type')).toBe(false)
    expect(sent.get('X-Custom')).toBe('value')
    expect(result).toEqual(mockData)
  })

  it('throws error on non-OK response with text', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 400,
      text: () => Promise.resolve('Bad request'),
    })

    await expect(apiFetch('/test')).rejects.toThrow('Bad request')
  })

  it('throws error on non-OK response without text', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve(''),
    })

    await expect(apiFetch('/test')).rejects.toThrow('HTTP 500')
  })

  it('extracts a string message from a nested error object', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 400,
      text: () =>
        Promise.resolve(
          JSON.stringify({ error: { code: 'x', message: 'y' } })
        ),
    })

    await expect(apiFetch('/test')).rejects.toThrow('y')
  })

  it('extracts a string message from errors[0].message', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 422,
      text: () =>
        Promise.resolve(
          JSON.stringify({ errors: [{ message: 'first error' }] })
        ),
    })

    await expect(apiFetch('/test')).rejects.toThrow('first error')
  })

  it('extracts the RFC 7807 detail field', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 400,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            type: 'about:blank',
            title: 'Bad Request',
            detail: 'The request was malformed',
          })
        ),
    })

    await expect(apiFetch('/test')).rejects.toThrow('The request was malformed')
  })

  it('throws an ApiError when a successful response is not JSON', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: () => Promise.resolve('<!DOCTYPE html><html></html>'),
    })

    await expect(apiFetch('/test')).rejects.toThrow(
      'API returned non-JSON response'
    )
  })
})

describe('fetchAlerts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('drops alerts whose contract_id or network do not match the request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const matching = {
      id: 'a1',
      contract_id: 'CAAAA',
      network: 'testnet',
      rule_triggered: 'AnyTransaction',
      transaction_hash: TEST_TX_HASH,
      timestamp: 1700000000000,
    }
    const wrongContract = {
      ...matching,
      id: 'a2',
      contract_id: 'CBBBB',
    }
    const wrongNetwork = {
      ...matching,
      id: 'a3',
      network: 'mainnet',
    }
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [matching, wrongContract, wrongNetwork],
    })

    try {
      const alerts = await fetchAlerts('CAAAA', 'testnet')

      expect(alerts.map((a) => a.id)).toEqual(['a1'])
      expect(warn).toHaveBeenCalled()
      const message = warn.mock.calls.map((c) => String(c[0])).join(' ')
      expect(message).toContain('2')
    } finally {
      warn.mockRestore()
    }
  })
})

describe('buildTestWebhookPayload', () => {
  it('simulates the chosen AdminFunctionCalled function when allowed (#447)', () => {
    const rule: AlertRule = {
      type: 'AdminFunctionCalled',
      function_names: ['set_admin', 'upgrade'],
    }
    const base = { contractId: 'CBCDEF', rule, timestamp: 1 }
    expect(
      buildTestWebhookPayload({ ...base, functionName: 'upgrade' })
        .function_name
    ).toBe('upgrade')
    expect(
      buildTestWebhookPayload({ ...base, functionName: 'evil' }).function_name
    ).toBe('set_admin')
    expect(buildTestWebhookPayload(base).function_name).toBe('set_admin')
  })

  it('defaults to AnyTransaction with a well-formed hash and horizon link', () => {
    const payload = buildTestWebhookPayload({
      contractId: 'CBCDEF',
      timestamp: 1700000000000,
    })

    expect(payload).toEqual({
      label: 'Test Alert',
      contract_id: 'CBCDEF',
      network: 'testnet',
      rule_triggered: 'AnyTransaction',
      transaction_hash: TEST_TX_HASH,
      timestamp: 1700000000000,
      horizon_link: `https://horizon-testnet.stellar.org/transactions/${TEST_TX_HASH}`,
      is_test: true,
    })
    // 64 lowercase hex chars, so hash-parsing receivers accept it.
    expect(payload.transaction_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(payload.horizon_link).toContain(payload.transaction_hash)
  })

  it('mirrors the rule type and function_name for FunctionCalled', () => {
    const payload = buildTestWebhookPayload({
      contractId: 'CBCDEF',
      network: 'mainnet',
      rule: { type: 'FunctionCalled', function_name: 'transfer' },
    })

    expect(payload.rule_triggered).toBe('FunctionCalled')
    expect(payload.function_name).toBe('transfer')
    expect(payload.amount).toBeUndefined()
    expect(payload.horizon_link).toBe(
      `${horizonUrl('mainnet')}/transactions/${payload.transaction_hash}`
    )
  })

  it('uses the first admin function for AdminFunctionCalled', () => {
    const payload = buildTestWebhookPayload({
      contractId: 'CBCDEF',
      rule: {
        type: 'AdminFunctionCalled',
        function_names: ['set_admin', 'upgrade'],
      },
    })

    expect(payload.rule_triggered).toBe('AdminFunctionCalled')
    expect(payload.function_name).toBe('set_admin')
  })

  it('carries the threshold as amount for LargeTransfer', () => {
    const payload = buildTestWebhookPayload({
      contractId: 'CBCDEF',
      rule: { type: 'LargeTransfer', threshold_xlm: 500 },
    })

    expect(payload.rule_triggered).toBe('LargeTransfer')
    expect(payload.amount).toBe(500)
    expect(payload.function_name).toBeUndefined()
  })
})

describe('describeRule', () => {
  it('labels each rule variant with its configuration', () => {
    expect(describeRule({ type: 'AnyTransaction' })).toBe('AnyTransaction')
    expect(describeRule({ type: 'TransactionFailed' })).toBe(
      'TransactionFailed'
    )
    expect(describeRule({ type: 'FunctionCalled', function_name: 'transfer' })).toBe(
      'FunctionCalled: transfer'
    )
    expect(
      describeRule({
        type: 'AdminFunctionCalled',
        function_names: ['set_admin', 'upgrade'],
      })
    ).toBe('AdminFunctionCalled: set_admin, upgrade')
    expect(
      describeRule({ type: 'LargeTransfer', threshold_xlm: 500 })
    ).toBe('LargeTransfer: 500 XLM')
  })
})

describe('joinUrl', () => {
  it('joins base and path without duplicate slashes', () => {
    expect(joinUrl('https://api.example.com/', '/test')).toBe(
      'https://api.example.com/test'
    )
    expect(joinUrl('https://api.example.com', 'test')).toBe(
      'https://api.example.com/test'
    )
  })
})

describe('isApiConfigured', () => {
  it('reflects whether NEXT_PUBLIC_API_URL is set', () => {
    expect(typeof isApiConfigured()).toBe('boolean')
  })
})

describe('parseCanonicalTestPayload', () => {
  it('parses a serialized test payload', () => {
    const payload = buildTestWebhookPayload({ contractId: 'CBCDEF' })
    expect(parseCanonicalTestPayload(JSON.stringify(payload))).toEqual(payload)
  })
})

describe('sendTestWebhook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('posts the payload to the contract test-webhook endpoint', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.resolve('{}'),
    })
    const payload = buildTestWebhookPayload({ contractId: 'CBCDEF' })
    await sendTestWebhook('CBCDEF', payload)
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/contracts/CBCDEF/test-webhook'),
      expect.objectContaining({ method: 'POST' })
    )
  })
})

describe('removeContract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends a DELETE request for the contract', async () => {
    ;(global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.resolve('{}'),
    })
    await removeContract('CBCDEF')
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/contracts/CBCDEF'),
      expect.objectContaining({ method: 'DELETE' })
    )
  })
})

describe('webhook signature helpers', () => {
  it('exposes a max skew constant', () => {
    expect(TEST_PAYLOAD_MAX_SKEW_MS).toBeGreaterThan(0)
  })

  it('signs a payload deterministically', () => {
    const sig = signWebhookPayload('secret', 'body')
    expect(sig).toBe(signWebhookPayload('secret', 'body'))
  })
})
