import { AccessGrantItem, AccessMode, AccessStatus, FeatureKey, UserAccountProfile } from '../types';

export interface ResolvedAccess {
  allowed: boolean;
  status: AccessStatus;
  badgeText: string;
  badgeClass: string;
}

const BADGE_MAP: Record<AccessStatus, { text: string; cls: string }> = {
  free: { text: 'Free', cls: 'bg-success-container text-on-success-container' },
  paid: { text: 'Paid', cls: 'bg-warning-container text-on-warning-container' },
  locked: { text: 'Locked', cls: 'bg-light-error-container text-light-on-error-container' },
  purchased: { text: 'Purchased', cls: 'bg-success-container text-on-success-container' },
  admin_granted: { text: 'Admin Granted', cls: 'bg-light-primary-container text-light-on-primary-container' },
  expired: { text: 'Expired', cls: 'bg-light-error-container text-light-on-error-container' },
};

export function resolveFeatureAccess(params: {
  featureKey: FeatureKey;
  globalConfig: Record<FeatureKey, AccessMode>;
  studentOverrides?: Record<FeatureKey, AccessMode>;
  grants?: AccessGrantItem[];
  user?: UserAccountProfile | null;
}): ResolvedAccess {
  const { featureKey, globalConfig, studentOverrides, grants = [], user } = params;

  // Admin & Teacher always have studio inspection access
  if (
    user &&
    (user.role === 'super_admin' ||
      user.role === 'admin' ||
      user.role === 'branch_manager' ||
      user.role === 'teacher')
  ) {
    return {
      allowed: true,
      status: 'admin_granted',
      badgeText: 'Faculty / Admin',
      badgeClass: BADGE_MAP.admin_granted.cls,
    };
  }

  // 1. Explicit per-resource grant check
  const matchingGrant = grants.find(
    (g) =>
      g.studentUid === user?.uid &&
      (g.resourceId === featureKey ||
        g.resourceType === featureKey ||
        (featureKey === 'tests' && g.resourceType === 'test') ||
        (featureKey === 'labs' && g.resourceType === 'lab') ||
        (featureKey === 'videos' && g.resourceType === 'video'))
  );
  if (matchingGrant) {
    if (matchingGrant.expiresAt && new Date(matchingGrant.expiresAt).getTime() < Date.now()) {
      return {
        allowed: false,
        status: 'expired',
        badgeText: BADGE_MAP.expired.text,
        badgeClass: BADGE_MAP.expired.cls,
      };
    }
    const allowed =
      matchingGrant.status === 'free' ||
      matchingGrant.status === 'purchased' ||
      matchingGrant.status === 'admin_granted';
    return {
      allowed,
      status: matchingGrant.status,
      badgeText: BADGE_MAP[matchingGrant.status].text,
      badgeClass: BADGE_MAP[matchingGrant.status].cls,
    };
  }

  // 2. Student-specific feature override configured in Admin Dashboard
  const effectiveMode: AccessMode = studentOverrides?.[featureKey] || globalConfig[featureKey] || 'paid';
  if (effectiveMode === 'locked') {
    return {
      allowed: false,
      status: 'locked',
      badgeText: BADGE_MAP.locked.text,
      badgeClass: BADGE_MAP.locked.cls,
    };
  }
  if (effectiveMode === 'free') {
    return {
      allowed: true,
      status: 'free',
      badgeText: BADGE_MAP.free.text,
      badgeClass: BADGE_MAP.free.cls,
    };
  }

  // Paid mode: allowed if student enrollmentStatus === 'enrolled'
  const isEnrolled = user?.enrollmentStatus === 'enrolled';
  const status: AccessStatus = isEnrolled ? 'purchased' : 'paid';
  return {
    allowed: isEnrolled,
    status,
    badgeText: isEnrolled ? 'Enrolled Access' : 'Paid Upgrade Required',
    badgeClass: BADGE_MAP[status].cls,
  };
}
