export type AnalyticsRangePreset = 'all' | 'today' | 'week' | 'month' | 'custom';

export interface AnalyticsDateWindow {
  preset: AnalyticsRangePreset;
  from: string | null;
  to: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function resolveAnalyticsDateWindow(input?: {
  range?: string | null;
  from?: string | null;
  to?: string | null;
}): { ok: true; window: AnalyticsDateWindow } | { ok: false; error: string } {
  const rawRange = String(input?.range || '').trim().toLowerCase();
  const rawFrom = String(input?.from || '').trim();
  const rawTo = String(input?.to || '').trim();

  if (!rawRange && !rawFrom && !rawTo) {
    return { ok: true, window: { preset: 'all', from: null, to: null } };
  }

  const today = new Date().toISOString().slice(0, 10);

  if (rawRange === 'all' && !rawFrom && !rawTo) {
    return { ok: true, window: { preset: 'all', from: null, to: null } };
  }

  if (rawRange === 'today') {
    return { ok: true, window: { preset: 'today', from: today, to: today } };
  }

  if (rawRange === 'week') {
    const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    return { ok: true, window: { preset: 'week', from: weekAgo, to: today } };
  }

  if (rawRange === 'month') {
    const monthStart = `${today.slice(0, 7)}-01`;
    return { ok: true, window: { preset: 'month', from: monthStart, to: today } };
  }

  if (rawRange && rawRange !== 'custom') {
    return {
      ok: false,
      error: 'Invalid analytics range preset. Expected today, week, month, custom, or all.',
    };
  }

  const resolvedFrom = rawFrom || (rawTo || today);
  const resolvedTo = rawTo || today;
  if (!DATE_RE.test(resolvedFrom) || !DATE_RE.test(resolvedTo)) {
    return { ok: false, error: 'Custom analytics dates must use YYYY-MM-DD format.' };
  }
  if (resolvedFrom > resolvedTo) {
    return { ok: false, error: 'Start date (from) cannot be later than end date (to).' };
  }
  return { ok: true, window: { preset: 'custom', from: resolvedFrom, to: resolvedTo } };
}
