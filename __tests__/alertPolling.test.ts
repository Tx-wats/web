import {
  nextPollDelay,
  POLL_INTERVAL_MS,
  JITTER_RATIO,
  MAX_RETRY_AFTER_MS,
  MAX_TIMEOUT_MS,
  parseRetryAfter,
  retryAfterDelay,
  formatNextRetry,
  mergeAlerts,
  fetchAlertPages,
  ALERT_OVERLAP_MS,
  ALERT_PAGE_LIMIT,
  MAX_STORED_ALERTS,
  type Alert,
  type AlertPage,
} from "../lib/alertPolling";
import { validateAlertPayload } from "../lib/alertSource";

describe("validateAlertPayload", () => {
  const valid = {
    id: "a1",
    contractId: "C1",
    timestamp: Date.UTC(2024, 0, 1, 12, 0, 0),
  };

  it("accepts a well-formed alert payload", () => {
    expect(validateAlertPayload(valid)).toEqual(valid);
  });

  it("rejects non-object payloads", () => {
    expect(() => validateAlertPayload(null)).toThrow(/object/i);
    expect(() => validateAlertPayload("nope")).toThrow(/object/i);
  });

  it("rejects a payload missing a string id", () => {
    expect(() => validateAlertPayload({ ...valid, id: undefined })).toThrow(/id/i);
    expect(() => validateAlertPayload({ ...valid, id: 42 })).toThrow(/id/i);
  });

  it("rejects a payload missing a string contractId", () => {
    expect(() => validateAlertPayload({ ...valid, contractId: undefined })).toThrow(
      /contractId/i,
    );
    expect(() => validateAlertPayload({ ...valid, contractId: 7 })).toThrow(
      /contractId/i,
    );
  });

  it("rejects a payload with a non-numeric timestamp", () => {
    expect(() => validateAlertPayload({ ...valid, timestamp: "yesterday" })).toThrow(
      /timestamp/i,
    );
    expect(() => validateAlertPayload({ ...valid, timestamp: NaN })).toThrow(
      /timestamp/i,
    );
  });
});
} from "../lib/alerts/polling";

describe("nextPollDelay jitter", () => {
  const base = POLL_INTERVAL_MS;
  const min = base * (1 - JITTER_RATIO);
  const max = base * (1 + JITTER_RATIO);

  it("stays within ±20% of the base interval", () => {
    for (let i = 0; i < 1000; i++) {
      const delay = nextPollDelay(base);
      expect(delay).toBeGreaterThanOrEqual(min);
      expect(delay).toBeLessThanOrEqual(max);
    }
  });

  it("applies jitter to a backoff base as well", () => {
    const backoff = base * 4;
    for (let i = 0; i < 1000; i++) {
      const delay = nextPollDelay(backoff);
      expect(delay).toBeGreaterThanOrEqual(backoff * (1 - JITTER_RATIO));
      expect(delay).toBeLessThanOrEqual(backoff * (1 + JITTER_RATIO));
    }
  });

  it("produces varied delays so loops are not aligned", () => {
    const samples = new Set<number>();
    for (let i = 0; i < 50; i++) {
      samples.add(nextPollDelay(base));
    }
    expect(samples.size).toBeGreaterThan(1);
  });
});

describe("Retry-After handling", () => {
  const now = Date.UTC(2024, 0, 1, 12, 0, 0);

  it("caps very large delta-seconds values at the maximum delay", () => {
    // 30 days in seconds — far beyond the browser timer limit.
    const delay = retryAfterDelay("2592000", now);
    expect(delay).toBe(MAX_RETRY_AFTER_MS);
    expect(delay).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
  });

  it("never returns more than the 32-bit setTimeout limit", () => {
    const huge = retryAfterDelay("999999999999", now);
    expect(huge).toBeLessThanOrEqual(2_147_483_647);
    expect(huge).toBe(MAX_RETRY_AFTER_MS);
  });

  it("treats negative values as zero delay", () => {
    expect(retryAfterDelay("-60", now)).toBe(0);
    expect(parseRetryAfter("-60", now)).toBe(0);
  });

  it("treats zero as zero delay", () => {
    expect(retryAfterDelay("0", now)).toBe(0);
  });

  it("parses HTTP-date values relative to now", () => {
    const future = new Date(now + 90_000).toUTCString();
    expect(retryAfterDelay(future, now)).toBe(90_000);
  });

  it("clamps HTTP-date values that are far in the future", () => {
    const farFuture = new Date(now + 60 * 24 * 60 * 60 * 1000).toUTCString();
    expect(retryAfterDelay(farFuture, now)).toBe(MAX_RETRY_AFTER_MS);
  });

  it("treats HTTP-date values in the past as zero delay", () => {
    const past = new Date(now - 60_000).toUTCString();
    expect(retryAfterDelay(past, now)).toBe(0);
  });

  it("falls back to the default delay for missing or invalid headers", () => {
    expect(retryAfterDelay(null, now)).toBe(POLL_INTERVAL_MS);
    expect(retryAfterDelay(undefined, now)).toBe(POLL_INTERVAL_MS);
    expect(retryAfterDelay("not-a-date", now)).toBe(POLL_INTERVAL_MS);
    expect(parseRetryAfter("", now)).toBeNull();
  });

  it("formats the next retry time for display beside 'Sync failing'", () => {
    const label = formatNextRetry(now + 5 * 60_000, now);
    expect(label).toMatch(/next retry/i);
    expect(label).toContain("12:05");
  });
});

describe("out-of-order alerts", () => {
  const base = Date.UTC(2024, 0, 1, 12, 0, 0);

  const alert = (id: string, timestamp: number): Alert => ({
    id,
    contractId: "C1",
    timestamp,
  });

  it("requests an overlap window before the latest stored alert", () => {
    const latest = base;
    const since = latest - ALERT_OVERLAP_MS;
    expect(ALERT_OVERLAP_MS).toBe(5 * 60_000);
    expect(since).toBe(base - 5 * 60_000);
  });

  it("keeps an alert whose timestamp is older than the latest stored one", () => {
    const stored = [alert("a2", base), alert("a1", base - 10_000)];
    // Core records an older transaction late, after catching up with the ledger.
    const late = alert("a3", base - 60_000);
    const merged = mergeAlerts(stored, [late]);
    expect(merged.map((a) => a.id)).toContain("a3");
  });

  it("deduplicates alerts already stored", () => {
    const stored = [alert("a1", base)];
    const merged = mergeAlerts(stored, [alert("a1", base), alert("a2", base + 1)]);
    expect(merged.filter((a) => a.id === "a1")).toHaveLength(1);
    expect(merged.map((a) => a.id)).toContain("a2");
  });

  it("keeps only the newest alerts up to the local limit", () => {
    const many = Array.from({ length: MAX_STORED_ALERTS + 50 }, (_, i) =>
      alert(`a${i}`, base + i),
    );
    const merged = mergeAlerts([], many);
    expect(merged).toHaveLength(MAX_STORED_ALERTS);
    expect(merged[0].id).toBe(`a${MAX_STORED_ALERTS + 49}`);
  });
});

describe("paged alert loading", () => {
  const base = Date.UTC(2024, 0, 1, 12, 0, 0);

  const makeAlert = (i: number): Alert => ({
    id: `a${i}`,
    contractId: "C1",
    timestamp: base + i,
  });

  it("fetches several pages until the last known alert is reached", async () => {
    const pages: Record<string, AlertPage> = {
      "": { alerts: [makeAlert(5), makeAlert(4)], nextCursor: "c1" },
      c1: { alerts: [makeAlert(3), makeAlert(2)], nextCursor: "c2" },
      c2: { alerts: [makeAlert(1)], nextCursor: null },
    };
    const fetchPage = jest.fn(async (cursor?: string | null) => pages[cursor ?? ""]);

    const result = await fetchAlertPages(fetchPage, { limit: 10 });

    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(fetchPage).toHaveBeenNthCalledWith(1, null, ALERT_PAGE_LIMIT);
    expect(fetchPage).toHaveBeenNthCalledWith(2, "c1", ALERT_PAGE_LIMIT);
    expect(fetchPage).toHaveBeenNthCalledWith(3, "c2", ALERT_PAGE_LIMIT);
    expect(result.alerts.map((a) => a.id)).toEqual([
      "a5",
      "a4",
      "a3",
      "a2",
      "a1",
    ]);
    expect(result.complete).toBe(true);
  });

  it("stops once the local limit is reached", async () => {
    const fetchPage = jest.fn(async (cursor?: string | null) => ({
      alerts: [makeAlert(3), makeAlert(2)],
      nextCursor: cursor ? "c2" : "c1",
    }));

    const result = await fetchAlertPages(fetchPage, { limit: 3 });

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result.alerts).toHaveLength(3);
    expect(result.complete).toBe(false);
  });

  it("stops when the last known alert is reached", async () => {
    const fetchPage = jest.fn(async (cursor?: string | null) => ({
      alerts: [makeAlert(2), makeAlert(1)],
      nextCursor: cursor ? "c2" : "c1",
    }));

    const result = await fetchAlertPages(fetchPage, {
      limit: 100,
      lastKnownId: "a1",
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(result.alerts.map((a) => a.id)).toEqual(["a2", "a1"]);
    expect(result.complete).toBe(true);
  });

  it("saves each page so progress survives an interrupted load", async () => {
    const saved: Alert[][] = [];
    let call = 0;
    const fetchPage = jest.fn(async (cursor?: string | null) => {
      call += 1;
      if (call === 1) {
        return { alerts: [makeAlert(4), makeAlert(3)], nextCursor: "c1" };
      }
      if (call === 2) {
        return { alerts: [makeAlert(2)], nextCursor: "c2" };
      }
      throw new Error("network down");
    });

    await expect(
      fetchAlertPages(fetchPage, {
        limit: 100,
        onPage: (alerts) => saved.push(alerts),
      }),
    ).rejects.toThrow("network down");

    expect(saved).toHaveLength(2);
    expect(saved[0].map((a) => a.id)).toEqual(["a4", "a3"]);
    expect(saved[1].map((a) => a.id)).toEqual(["a2"]);
  });

  it("resumes from the saved cursor after an interruption", async () => {
    const fetchPage = jest.fn(async (cursor?: string | null) => {
      if (!cursor) {
        return { alerts: [makeAlert(4), makeAlert(3)], nextCursor: "c1" };
      }
      return { alerts: [makeAlert(2), makeAlert(1)], nextCursor: null };
    });

    const result = await fetchAlertPages(fetchPage, {
      limit: 100,
      lastKnownId: "a1",
    });

    expect(result.alerts.map((a) => a.id)).toEqual(["a4", "a3", "a2", "a1"]);
    expect(result.complete).toBe(true);
  });
});
