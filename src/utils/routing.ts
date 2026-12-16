import { RouteId } from '../types';

export type LoginPortalHint = 'student' | 'teacher' | 'admin';

export interface ParsedAppLocation {
  route: RouteId;
  loginPortalHint?: LoginPortalHint;
  resetToken?: string;
}

const VALID_ROUTES: RouteId[] = [
  'home',
  'login',
  'student',
  'international',
  'teacher',
  'teacher-analytics',
  'admin',
  'admin-students',
  'admin-fees',
  'exam',
  'library',
  'classroom',
  'videos',
  'science-lab',
  'sim-player',
];

const PATH_TO_ROUTE_MAP: Record<string, { route: RouteId; loginPortalHint?: LoginPortalHint }> = {
  '/': { route: 'home' },
  '/index.html': { route: 'home' },
  '/home': { route: 'home' },
  '/login': { route: 'login' },
  '/admin/login': { route: 'login', loginPortalHint: 'admin' },
  '/teacher/login': { route: 'login', loginPortalHint: 'teacher' },
  '/student/login': { route: 'login', loginPortalHint: 'student' },
  '/admin': { route: 'admin' },
  '/admin/students': { route: 'admin-students' },
  '/admin-students': { route: 'admin-students' },
  '/admin/fees': { route: 'admin-fees' },
  '/admin-fees': { route: 'admin-fees' },
  '/teacher': { route: 'teacher' },
  '/teacher/analytics': { route: 'teacher-analytics' },
  '/teacher-analytics': { route: 'teacher-analytics' },
  '/student': { route: 'student' },
  '/international': { route: 'international' },
  '/exam': { route: 'exam' },
  '/library': { route: 'library' },
  '/classroom': { route: 'classroom' },
  '/videos': { route: 'videos' },
  '/science-lab': { route: 'science-lab' },
  '/sim-player': { route: 'sim-player' },
};

function normalizePath(pathname: string): string {
  const clean = (pathname || '/').split('?')[0].trim().toLowerCase();
  if (!clean || clean === '/') return '/';
  const withSlash = clean.startsWith('/') ? clean : `/${clean}`;
  return withSlash.length > 1 && withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash;
}

function extractQueryParams(search?: string, hashQuery?: string): URLSearchParams {
  const merged = new URLSearchParams(search ? (search.startsWith('?') ? search : `?${search}`) : '');
  if (hashQuery) {
    const hParams = new URLSearchParams(hashQuery);
    hParams.forEach((value, key) => {
      if (!merged.has(key)) merged.set(key, value);
    });
  }
  return merged;
}

export function parseRouteFromUrl(pathname: string, hash = '', search = ''): ParsedAppLocation {
  const cleanHash = (hash || '').trim();
  let hashRouteCandidate = '';
  let hashQuery = '';

  if (cleanHash.startsWith('#/') || (cleanHash.startsWith('#') && cleanHash.length > 1)) {
    const withoutHash = cleanHash.replace(/^#\/?/, '');
    const qIdx = withoutHash.indexOf('?');
    hashRouteCandidate = (qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash).trim().toLowerCase();
    hashQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
  }

  const queryParams = extractQueryParams(search, hashQuery);
  const resetToken = queryParams.get('resetToken')?.trim() || undefined;
  const portalParam = queryParams.get('portal')?.trim().toLowerCase();
  const queryPortalHint: LoginPortalHint | undefined =
    portalParam === 'admin' || portalParam === 'teacher' || portalParam === 'student'
      ? portalParam
      : undefined;

  if (hashRouteCandidate) {
    if (hashRouteCandidate === 'admin/login') {
      return { route: 'login', loginPortalHint: 'admin', resetToken };
    }
    if (hashRouteCandidate === 'teacher/login') {
      return { route: 'login', loginPortalHint: 'teacher', resetToken };
    }
    if (hashRouteCandidate === 'student/login') {
      return { route: 'login', loginPortalHint: 'student', resetToken };
    }
    const mappedFromHash = PATH_TO_ROUTE_MAP[`/${hashRouteCandidate}`];
    if (mappedFromHash) {
      return {
        route: mappedFromHash.route,
        loginPortalHint: mappedFromHash.loginPortalHint || queryPortalHint,
        resetToken,
      };
    }
    if (VALID_ROUTES.includes(hashRouteCandidate as RouteId)) {
      return {
        route: hashRouteCandidate as RouteId,
        loginPortalHint: queryPortalHint,
        resetToken,
      };
    }
  }

  const normalizedPath = normalizePath(pathname);
  const mappedPath = PATH_TO_ROUTE_MAP[normalizedPath];
  if (mappedPath) {
    return {
      route: mappedPath.route,
      loginPortalHint: mappedPath.loginPortalHint || queryPortalHint,
      resetToken,
    };
  }

  return {
    route: 'home',
    loginPortalHint: queryPortalHint,
    resetToken,
  };
}

export function routeToPath(
  route: RouteId,
  options?: { portal?: LoginPortalHint; resetToken?: string }
): string {
  let basePath = '/';
  switch (route) {
    case 'home':
      basePath = '/';
      break;
    case 'login':
      if (options?.portal === 'admin') basePath = '/admin/login';
      else if (options?.portal === 'teacher') basePath = '/teacher/login';
      else basePath = '/login';
      break;
    case 'admin':
      basePath = '/admin';
      break;
    case 'admin-students':
      basePath = '/admin/students';
      break;
    case 'admin-fees':
      basePath = '/admin/fees';
      break;
    case 'teacher':
      basePath = '/teacher';
      break;
    case 'teacher-analytics':
      basePath = '/teacher/analytics';
      break;
    case 'student':
      basePath = '/student';
      break;
    case 'international':
      basePath = '/international';
      break;
    case 'exam':
      basePath = '/exam';
      break;
    case 'library':
      basePath = '/library';
      break;
    case 'classroom':
      basePath = '/classroom';
      break;
    case 'videos':
      basePath = '/videos';
      break;
    case 'science-lab':
      basePath = '/science-lab';
      break;
    case 'sim-player':
      basePath = '/sim-player';
      break;
    default:
      basePath = '/';
      break;
  }

  if (options?.resetToken) {
    const sp = new URLSearchParams();
    sp.set('resetToken', options.resetToken);
    return `${basePath}?${sp.toString()}`;
  }
  return basePath;
}
