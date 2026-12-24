import { formatAmount } from "./formatAmount";

export interface CsvRow {
  [key: string]: string | number | bigint | null | undefined;
}

/**
 * Escape a single CSV cell value.
 */
function escapeCsvCell(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }

  const str = typeof value === "bigint" ? value.toString() : String(value);

  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

/**
 * Serialize rows to CSV text.
 *
 * Amounts are formatted with `grouping: false` so exported values remain
 * machine-parseable numbers (no thousands separators).
 */
export function toCsv(rows: CsvRow[], columns?: string[]): string {
  if (rows.length === 0) {
    return "";
  }

  const headers = columns ?? Object.keys(rows[0]);
  const lines: string[] = [headers.map(escapeCsvCell).join(",")];

  for (const row of rows) {
    const cells = headers.map((header) => {
      const value = row[header];

      if (typeof value === "string" && /^-?\d[\d,]*(\.\d+)?$/.test(value)) {
        // Normalize numeric-looking strings to ungrouped form for CSV consumers.
        return escapeCsvCell(value.replace(/,/g, ""));
      }

      return escapeCsvCell(value);
    });

    lines.push(cells.join(","));
  }

  return lines.join("\n");
}

/**
 * Format an amount for CSV export using ungrouped (machine-readable) output.
 */
export function formatCsvAmount(amount: bigint | number | string, decimals = 7): string {
  return formatAmount(amount, { grouping: false, decimals });
}
