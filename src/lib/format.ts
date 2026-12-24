export interface FormatAmountOptions {
  /**
   * Whether to group thousands with separators (e.g. `900,719,925.4740993`).
   * Defaults to `true` for human-readable display. Pass `false` for machine
   * output such as CSV exports, where grouped numbers do not parse as numbers.
   */
  grouping?: boolean;
}

/**
 * Formats an amount (number, string, or BigInt) with a fixed number of
 * decimal places.
 *
 * By default thousands are grouped for display. Use `{ grouping: false }`
 * for machine-readable output (e.g. CSV exports).
 */
export function formatAmount(
  amount: number | string | bigint,
  decimals = 7,
  options: FormatAmountOptions = {}
): string {
  const { grouping = true } = options;

  const raw = typeof amount === "bigint" ? amount.toString() : String(amount);
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;

  const [intPartRaw, fracPartRaw = ""] = unsigned.split(".");
  const intPart = intPartRaw === "" ? "0" : intPartRaw;
  const fracPart = fracPartRaw.slice(0, decimals).padEnd(decimals, "0");

  const groupedInt = grouping
    ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    : intPart;

  const result = decimals > 0 ? `${groupedInt}.${fracPart}` : groupedInt;
  return negative ? `-${result}` : result;
}
