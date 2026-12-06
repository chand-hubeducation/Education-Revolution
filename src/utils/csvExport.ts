export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function buildCsvContent<T extends Record<string, string | number | boolean | null | undefined>>(
  headers: Array<{ key: keyof T; label: string }>,
  rows: T[]
): string {
  const headerLine = headers.map((h) => escapeCsvCell(h.label)).join(',');
  const dataLines = rows.map((row) => headers.map((h) => escapeCsvCell(row[h.key])).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export function downloadCsvFile<T extends Record<string, string | number | boolean | null | undefined>>(
  filename: string,
  headers: Array<{ key: keyof T; label: string }>,
  rows: T[]
): void {
  const csv = buildCsvContent(headers, rows);
  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
