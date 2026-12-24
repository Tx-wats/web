/**
 * Historical Alert Webhook Replay (#464)
 *
 * Replays are sent through the server-side proxy so that signing, payload
 * formats, custom headers, timeouts and rate limits are handled server-side
 * (and so browser CORS restrictions on webhook receivers are avoided).
 */
export async function replayHistoricalAlert(
  alertId: string,
  webhookUrl: string,
  payload: Record<string, unknown>,
  format?: string
) {
  try {
    const response = await fetch('/api/test-webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: webhookUrl,
        alertId,
        payload,
        format,
        replay: true,
      }),
    })

    let data: Record<string, unknown> | null = null
    try {
      data = await response.json()
    } catch {
      data = null
    }

    const success =
      response.ok && (data === null || data.success !== false)

    return {
      success,
      status: response.status,
      error:
        (data && typeof data.error === 'string' && data.error) ||
        (success ? undefined : `Replay failed with status ${response.status}`),
    }
  } catch (error) {
    return {
      success: false,
      status: 0,
      error: error instanceof Error ? error.message : 'Replay request failed',
    }
  }
}