export type DeviceType = 'desktop' | 'mobile' | 'tablet' | 'unknown';

export interface ParsedDeviceInfo {
  deviceLabel: string;
  deviceType: DeviceType;
  browser: string;
  os: string;
  sanitizedUserAgent: string | null;
}

export function isMultiDeviceRole(role: string | null | undefined): boolean {
  return (
    role === 'super_admin' ||
    role === 'admin' ||
    role === 'branch_manager' ||
    role === 'teacher'
  );
}

export function parseDeviceInfo(userAgent: string | null | undefined): ParsedDeviceInfo {
  const raw = String(userAgent || '').trim().slice(0, 240);
  if (!raw) {
    return {
      deviceLabel: 'Unknown Device',
      deviceType: 'unknown',
      browser: 'Unknown Browser',
      os: 'Unknown OS',
      sanitizedUserAgent: null,
    };
  }

  let browser = 'Browser';
  if (/EdgA?\//i.test(raw)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(raw)) browser = 'Opera';
  else if (/Chrome\//i.test(raw) && !/Chromium\//i.test(raw)) browser = 'Chrome';
  else if (/CriOS\//i.test(raw)) browser = 'Chrome';
  else if (/Firefox\/|FxiOS\//i.test(raw)) browser = 'Firefox';
  else if (/Safari\//i.test(raw) && !/Chrome\//i.test(raw)) browser = 'Safari';
  else if (/curl\//i.test(raw)) browser = 'cURL';
  else if (/node|undici|fetch/i.test(raw)) browser = 'API Client';

  let os = 'Unknown OS';
  let deviceType: DeviceType = 'desktop';
  if (/iPad/i.test(raw)) {
    os = 'iPadOS';
    deviceType = 'tablet';
  } else if (/iPhone/i.test(raw)) {
    os = 'iOS';
    deviceType = 'mobile';
  } else if (/Android/i.test(raw)) {
    os = 'Android';
    deviceType = /Mobile/i.test(raw) ? 'mobile' : 'tablet';
  } else if (/Windows NT/i.test(raw)) {
    os = 'Windows';
    deviceType = 'desktop';
  } else if (/Mac OS X|Macintosh/i.test(raw)) {
    os = 'macOS';
    deviceType = 'desktop';
  } else if (/CrOS/i.test(raw)) {
    os = 'ChromeOS';
    deviceType = 'desktop';
  } else if (/Linux/i.test(raw)) {
    os = 'Linux';
    deviceType = 'desktop';
  }

  const deviceLabel =
    browser !== 'Browser' && os !== 'Unknown OS'
      ? `${browser} on ${os}`
      : os !== 'Unknown OS'
      ? `${os} ${deviceType === 'mobile' ? 'Mobile' : deviceType === 'tablet' ? 'Tablet' : 'Device'}`
      : browser !== 'Browser'
      ? browser
      : 'Web Device';

  return {
    deviceLabel,
    deviceType,
    browser,
    os,
    sanitizedUserAgent: raw,
  };
}

export function maskSessionIp(ip: string | null | undefined): string | null {
  const clean = String(ip || '').trim();
  if (!clean || clean === 'unknown') return null;
  if (clean.endsWith('***')) return clean;
  if (clean.includes(':')) {
    const parts = clean.split(':').filter(Boolean);
    return parts.length >= 2 ? `${parts[0]}:${parts[1]}::***` : '***';
  }
  const octets = clean.split('.');
  if (octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o))) {
    return `${octets[0]}.${octets[1]}.${octets[2]}.***`;
  }
  return clean.slice(0, 6) + '***';
}

export function maskEmailForSession(email: string | null | undefined): string | null {
  const val = String(email || '').trim().toLowerCase();
  if (!val || !val.includes('@')) return null;
  const [local, domain] = val.split('@');
  if (!local || !domain) return null;
  const shown = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${shown}***@${domain}`;
}

export function computeSessionTtlSeconds(rememberMe: boolean, envTtlHours?: number): {
  serverTtlSeconds: number;
  cookieTtlSeconds: number | null;
} {
  const defaultHours = Math.max(1, Math.min(168, Number(envTtlHours || 24)));
  if (rememberMe) {
    const sevenDays = 7 * 24 * 3600;
    return { serverTtlSeconds: sevenDays, cookieTtlSeconds: sevenDays };
  }
  return { serverTtlSeconds: defaultHours * 3600, cookieTtlSeconds: null };
}
