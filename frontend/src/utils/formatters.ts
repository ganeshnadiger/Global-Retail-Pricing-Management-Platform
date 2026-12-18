import type { IngestionJobError } from '../types/pricing';

interface ParsedDecimal {
  negative: boolean;
  intPart: string;
  fracPart: string;
}

const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/**
 * Parses a decimal string strictly without IEEE-754 floating-point loss.
 */
export function parseDecimalString(raw: string): ParsedDecimal | null {
  const trimmed = raw.trim();
  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const sign = match[1] ?? '';
  const intPartRaw = match[2] ?? '0';
  const fracPart = match[3] ?? '';
  const intPart = intPartRaw.replace(/^0+(?=\d)/, '');
  const isZero = intPart === '0' && /^0*$/.test(fracPart);
  return {
    negative: sign === '-' && !isZero,
    intPart,
    fracPart,
  };
}

/**
 * Compares two decimal strings using exact BigInt arithmetic.
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either is invalid.
 */
export function compareDecimals(a: string, b: string): -1 | 0 | 1 | null {
  const parsedA = parseDecimalString(a);
  const parsedB = parseDecimalString(b);
  if (!parsedA || !parsedB) {
    return null;
  }
  const scale = Math.max(parsedA.fracPart.length, parsedB.fracPart.length, 2);
  const bigA =
    (parsedA.negative ? -1n : 1n) *
    BigInt(parsedA.intPart + parsedA.fracPart.padEnd(scale, '0'));
  const bigB =
    (parsedB.negative ? -1n : 1n) *
    BigInt(parsedB.intPart + parsedB.fracPart.padEnd(scale, '0'));

  if (bigA < bigB) return -1;
  if (bigA > bigB) return 1;
  return 0;
}

/**
 * Computes the exact decimal difference (next - prev) as a fixed decimal string.
 */
export function subtractDecimals(next: string, prev: string): string | null {
  const parsedNext = parseDecimalString(next);
  const parsedPrev = parseDecimalString(prev);
  if (!parsedNext || !parsedPrev) {
    return null;
  }
  const scale = Math.max(parsedNext.fracPart.length, parsedPrev.fracPart.length, 2);
  const bigNext =
    (parsedNext.negative ? -1n : 1n) *
    BigInt(parsedNext.intPart + parsedNext.fracPart.padEnd(scale, '0'));
  const bigPrev =
    (parsedPrev.negative ? -1n : 1n) *
    BigInt(parsedPrev.intPart + parsedPrev.fracPart.padEnd(scale, '0'));
  const diff = bigNext - bigPrev;
  const negative = diff < 0n;
  const absStr = (negative ? -diff : diff).toString().padStart(scale + 1, '0');
  const intOut = absStr.slice(0, absStr.length - scale);
  const fracOut = absStr.slice(absStr.length - scale);
  return `${negative ? '-' : ''}${intOut}.${fracOut}`;
}

/**
 * Normalizes a valid decimal input string to exactly 2 decimal places (NUMERIC(12,2)).
 * Returns null if invalid or exceeds 10 integer digits.
 */
export function normalizePriceForApi(raw: string): string | null {
  const parsed = parseDecimalString(raw);
  if (!parsed) {
    return null;
  }
  if (parsed.fracPart.length > 2) {
    return null;
  }
  if (parsed.intPart.length > 10) {
    return null;
  }
  const frac = parsed.fracPart.padEnd(2, '0');
  return `${parsed.negative ? '-' : ''}${parsed.intPart}.${frac}`;
}

/**
 * Computes display percentage change between two decimal strings.
 * Used strictly for visual badges in the audit history timeline.
 */
export function computePercentDelta(prev: string, next: string): string | null {
  const prevNum = Number(prev);
  const nextNum = Number(next);
  if (!Number.isFinite(prevNum) || !Number.isFinite(nextNum) || prevNum === 0) {
    return null;
  }
  const pct = ((nextNum - prevNum) / prevNum) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

/**
 * Formats a NUMERIC(12,2) string using Intl.NumberFormat driven by ISO 4217 currency_code.
 */
export function formatCurrency(price: string, currencyCode: string): string {
  const safeCurrency = (currencyCode || 'USD').trim().toUpperCase();
  const parsed = parseDecimalString(price);
  if (!parsed) {
    return `${safeCurrency} ${price}`;
  }
  const numericValue = Number(price.trim());
  if (!Number.isFinite(numericValue)) {
    return `${safeCurrency} ${price}`;
  }
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: safeCurrency,
    }).format(numericValue);
  } catch {
    return `${safeCurrency} ${numericValue.toFixed(2)}`;
  }
}

/**
 * Formats an integer count with thousands separators.
 */
export function formatInteger(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
}

/**
 * Formats a file byte count into a human-readable string (e.g., "2.4 MB").
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Formats a timezone-naive ISO DATE ("YYYY-MM-DD") strictly in UTC so it never
 * shifts across local browser timezones (ADR-005).
 */
export function formatEffectiveDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) {
    return isoDate;
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return isoDate;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(dt);
}

/**
 * Formats a UTC ISO TIMESTAMPTZ string clearly with an explicit UTC suffix.
 */
export function formatUtcTimestamp(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) {
    return '—';
  }
  const dt = new Date(isoTimestamp);
  if (Number.isNaN(dt.getTime())) {
    return isoTimestamp;
  }
  const formatted = new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(dt);
  return `${formatted} UTC`;
}

/**
 * Formats the elapsed duration between two ISO timestamps.
 */
export function formatDuration(
  startedAt: string | null | undefined,
  completedAt: string | null | undefined
): string {
  if (!startedAt) {
    return '—';
  }
  const start = new Date(startedAt).getTime();
  const end = completedAt ? new Date(completedAt).getTime() : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) {
    return '—';
  }
  const ms = end - start;
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  return `${mins}m ${remSec}s`;
}

/**
 * Checks whether text starts with a spreadsheet formula trigger character.
 */
export function hasCsvFormulaPrefix(value: string): boolean {
  return /^[=+\-@\t\r]/.test(value) || /^[=+\-@\t\r]/.test(value.trimStart());
}

/**
 * Sanitizes and RFC-4180 escapes a single CSV cell value to prevent CSV formula
 * injection when analysts open exported error reports in Excel / Sheets (ADR-006).
 */
export function neutralizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const raw = typeof value === 'string' ? value : String(value);
  const neutralized = hasCsvFormulaPrefix(raw) ? `'${raw}` : raw;
  const escaped = neutralized.replace(/"/g, '""');
  return /[",\r\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

const CANONICAL_FEED_COLUMNS = [
  'Store ID',
  'SKU',
  'Product Name',
  'Price',
  'Date',
] as const;

/**
 * Generates and downloads a UTF-8 BOM CSV report of failed ingestion rows.
 * All fields are neutralized against spreadsheet formula injection.
 */
export function downloadJobErrorsCsv(
  filename: string,
  jobId: string,
  errors: readonly IngestionJobError[]
): void {
  const extraColumnSet = new Set<string>();
  for (const err of errors) {
    if (err.raw_row) {
      for (const key of Object.keys(err.raw_row)) {
        if (!(CANONICAL_FEED_COLUMNS as readonly string[]).includes(key)) {
          extraColumnSet.add(key);
        }
      }
    }
  }
  const extraColumns = Array.from(extraColumnSet).sort();

  const headers = [
    'Row Number',
    'Column',
    'Raw Value',
    'Error Message',
    ...CANONICAL_FEED_COLUMNS,
    ...extraColumns,
  ];

  const rows: string[] = [headers.map(neutralizeCsvCell).join(',')];

  for (const err of errors) {
    const rawRow = err.raw_row ?? {};
    const rowCells = [
      err.row_number,
      err.column_name ?? '',
      err.raw_value ?? '',
      err.error_message,
      ...CANONICAL_FEED_COLUMNS.map((col) => rawRow[col] ?? ''),
      ...extraColumns.map((col) => rawRow[col] ?? ''),
    ];
    rows.push(rowCells.map(neutralizeCsvCell).join(','));
  }

  // Prepend UTF-8 BOM so Excel displays multi-country Unicode names properly
  const csvContent = `\uFEFF${rows.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const safeBase = filename.replace(/\.csv$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_');
  const shortJobId = jobId.slice(0, 8);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${safeBase}_${shortJobId}_errors.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/**
 * Generates a UUID v4 string with safe fallback for non-secure HTTP contexts.
 */
export function createClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const rand = Math.floor(Math.random() * 16);
    const val = ch === 'x' ? rand : (rand & 0x3) | 0x8;
    return val.toString(16);
  });
}

/**
 * Formats a short checksum preview safely.
 */
export function shortChecksum(checksum: string): string {
  if (!checksum || checksum.length <= 14) {
    return checksum;
  }
  return `${checksum.slice(0, 8)}…${checksum.slice(-6)}`;
}
