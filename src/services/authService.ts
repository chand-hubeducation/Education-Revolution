import {
  applyActionCode,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
  verifyPasswordResetCode,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { applyFirebasePersistence, auth, db, googleProvider } from './firebase';
import { handleFirestoreError, OperationType } from './firestoreErrorHandler';
import {
  BranchId,
  CurriculumType,
  RouteId,
  UserAccountProfile,
  UserRole,
} from '../types';

export const BOOTSTRAP_ADMIN_EMAIL = 'educationrevolution90@gmail.com';

export function isSuperAdminRole(role?: string | null): boolean {
  return role === 'super_admin';
}

export function isAnyAdminRole(role?: string | null): boolean {
  return role === 'super_admin' || role === 'admin';
}

export function isAdminOrManagerRole(role?: string | null): boolean {
  return role === 'super_admin' || role === 'admin' || role === 'branch_manager';
}

const PUBLIC_ROUTES: RouteId[] = ['home', 'login'];
const ADMIN_ROUTES: RouteId[] = ['admin', 'admin-students', 'admin-fees'];
const TEACHER_ROUTES: RouteId[] = ['teacher', 'teacher-analytics'];

export function isPublicRoute(route: RouteId): boolean {
  return PUBLIC_ROUTES.includes(route);
}

export function canAccessRoute(route: RouteId, user: UserAccountProfile | null): {
  allowed: boolean;
  reason?: 'unauthenticated' | 'unverified_email' | 'suspended' | 'forbidden';
} {
  if (isPublicRoute(route)) return { allowed: true };
  if (!user) return { allowed: false, reason: 'unauthenticated' };
  if (user.authSource !== 'eri_session' && !user.emailVerified && !user.phoneVerified) {
    return { allowed: false, reason: 'unverified_email' };
  }
  if (
    user.accountStatus === 'suspended' ||
    user.admissionStatus === 'Rejected' ||
    user.admissionStatus === 'Inactive'
  ) {
    return { allowed: false, reason: 'suspended' };
  }

  if (ADMIN_ROUTES.includes(route)) {
    return isAdminOrManagerRole(user.role)
      ? { allowed: true }
      : { allowed: false, reason: 'forbidden' };
  }
  if (TEACHER_ROUTES.includes(route)) {
    return user.role === 'teacher' || isAdminOrManagerRole(user.role)
      ? { allowed: true }
      : { allowed: false, reason: 'forbidden' };
  }
  return { allowed: true };
}

export function getDefaultRouteForUser(user: UserAccountProfile): RouteId {
  if (isAdminOrManagerRole(user.role)) return 'admin';
  if (user.role === 'teacher') return 'teacher';
  if (user.role === 'international_student') return 'international';
  return 'student';
}

export async function loadOrProvisionUserProfile(
  fbUser: User,
  onboarding?: { curriculum?: CurriculumType; branchId?: BranchId }
): Promise<UserAccountProfile> {
  const uid = fbUser.uid;
  const email = fbUser.email || '';
  const isBootstrapAdmin = email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && fbUser.emailVerified;

  // Check trusted role registries first
  let resolvedRole: UserRole = isBootstrapAdmin ? 'super_admin' : 'student';

  try {
    if (isBootstrapAdmin) {
      resolvedRole = 'super_admin';
      const adminSnap = await getDoc(doc(db, 'admins', uid));
      if (!adminSnap.exists()) {
        await setDoc(doc(db, 'admins', uid), {
          uid,
          email,
          branchScope: 'all',
          role: 'super_admin',
          active: true,
          createdAt: serverTimestamp(),
        });
      }
    } else if (fbUser.emailVerified) {
      const adminSnap = await getDoc(doc(db, 'admins', uid));
      if (adminSnap.exists() && adminSnap.data()?.active !== false) {
        const docRole = adminSnap.data()?.role;
        if (docRole === 'super_admin') {
          resolvedRole = 'super_admin';
        } else if (docRole === 'admin' || adminSnap.data()?.branchScope === 'all') {
          resolvedRole = 'admin';
        } else {
          resolvedRole = 'branch_manager';
        }
      } else {
        const teacherSnap = await getDoc(doc(db, 'teachers', uid));
        if (teacherSnap.exists() && teacherSnap.data()?.active === true) {
          resolvedRole = 'teacher';
        }
      }
    }
  } catch (err) {
    // Non-admin/non-teacher reads on missing role doc may return permission-denied if not owner; handled safely
    console.warn('Role registry lookup note:', err instanceof Error ? err.message : err);
  }

  const userDocRef = doc(db, 'users', uid);
  let snap;
  if (fbUser.emailVerified) {
    try {
      snap = await getDoc(userDocRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}`);
    }
  }

  if (snap?.exists()) {
    const data = snap.data();
    const profileRole: UserRole =
      resolvedRole === 'super_admin' ||
      resolvedRole === 'admin' ||
      resolvedRole === 'branch_manager' ||
      resolvedRole === 'teacher'
        ? resolvedRole
        : (data.role as UserRole) || 'student';

    return {
      uid,
      email,
      emailVerified: fbUser.emailVerified,
      displayName: String(data.displayName || fbUser.displayName || email.split('@')[0] || 'ERI Scholar'),
      role: profileRole,
      curriculum: (data.curriculum as CurriculumType) || 'cbse',
      branchId: (data.branchId as BranchId) || 'sobhan',
      batchId: data.batchId ? String(data.batchId) : undefined,
      accountStatus: data.accountStatus === 'suspended' ? 'suspended' : 'active',
      enrollmentStatus:
        (data.enrollmentStatus as UserAccountProfile['enrollmentStatus']) || 'pending_review',
      timezone: (data.timezone as UserAccountProfile['timezone']) || 'IST',
    };
  }

  // First-time user provisioning (only if email is verified per Firestore rules)
  const chosenCurriculum: CurriculumType = onboarding?.curriculum || 'cbse';
  const isIntl = chosenCurriculum === 'igcse' || chosenCurriculum === 'a_level';
  const initialRole: UserRole =
    resolvedRole === 'super_admin'
      ? 'super_admin'
      : resolvedRole === 'admin'
      ? 'admin'
      : resolvedRole === 'branch_manager'
      ? 'branch_manager'
      : resolvedRole === 'teacher'
      ? 'teacher'
      : isIntl
      ? 'international_student'
      : 'student';

  // Firestore users collection rule expects 'admin' rather than 'super_admin' while admins/{uid} holds role: 'super_admin'
  const firestoreUserRole = initialRole === 'super_admin' ? 'admin' : initialRole;

  const branchId: BranchId =
    onboarding?.branchId || (isIntl ? 'online-global' : 'sobhan');
  const displayName = (fbUser.displayName || email.split('@')[0] || 'ERI Scholar').slice(0, 120);

  const newProfileDoc = {
    uid,
    displayName,
    role: firestoreUserRole,
    curriculum: chosenCurriculum,
    branchId,
    batchId: isIntl ? 'IGCSE-Global' : 'Batch-2026',
    accountStatus: 'active',
    enrollmentStatus: isBootstrapAdmin ? 'enrolled' : 'pending_review',
    timezone: isIntl ? 'GST' : 'IST',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (fbUser.emailVerified) {
    try {
      await setDoc(userDocRef, newProfileDoc);
      await setDoc(doc(db, 'users', uid, 'private', 'info'), {
        uid,
        email,
        updatedAt: serverTimestamp(),
      });
      if (isBootstrapAdmin) {
        const existingAdmin = await getDoc(doc(db, 'admins', uid));
        if (!existingAdmin.exists()) {
          await setDoc(doc(db, 'admins', uid), {
            uid,
            email,
            branchScope: 'all',
            role: 'super_admin',
            active: true,
            createdAt: serverTimestamp(),
          });
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
    }
  }

  return {
    uid,
    email,
    emailVerified: fbUser.emailVerified,
    displayName,
    role: initialRole,
    curriculum: chosenCurriculum,
    branchId,
    batchId: newProfileDoc.batchId,
    accountStatus: 'active',
    enrollmentStatus: isBootstrapAdmin ? 'enrolled' : 'pending_review',
    timezone: isIntl ? 'GST' : 'IST',
  };
}

export function subscribeToAuth(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}

function getFirebaseActionContinueUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/login`;
  }
  return 'https://education-revolution-institute.web.app/login';
}

export async function loginWithGoogle(
  onboarding?: {
    curriculum?: CurriculumType;
    branchId?: BranchId;
  },
  rememberMe = true
): Promise<UserAccountProfile> {
  await applyFirebasePersistence(rememberMe);
  const cred = await signInWithPopup(auth, googleProvider);
  if (cred.user.emailVerified) {
    try {
      const idToken = await cred.user.getIdToken();
      const { exchangeFirebaseSessionApi } = await import('./apiService');
      const exchanged = await exchangeFirebaseSessionApi({ idToken, rememberMe });
      return {
        ...exchanged.user,
        emailVerified: cred.user.emailVerified,
        authSource: 'eri_session',
      };
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        throw err;
      }
      // Fallback to Firestore profile resolution only if backend exchange endpoint is unreachable
    }
  }
  return loadOrProvisionUserProfile(cred.user, onboarding);
}

export async function loginWithEmail(
  email: string,
  password: string,
  rememberMe = true
): Promise<UserAccountProfile> {
  await applyFirebasePersistence(rememberMe);
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  if (cred.user.emailVerified) {
    try {
      const idToken = await cred.user.getIdToken();
      const { exchangeFirebaseSessionApi } = await import('./apiService');
      const exchanged = await exchangeFirebaseSessionApi({ idToken, rememberMe });
      return {
        ...exchanged.user,
        emailVerified: true,
        authSource: 'eri_session',
      };
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        throw err;
      }
      // Fallback to Firestore profile resolution only if backend exchange endpoint is unreachable
    }
  }
  return loadOrProvisionUserProfile(cred.user);
}

export async function registerStudentWithEmail(params: {
  displayName: string;
  email: string;
  password: string;
  curriculum: CurriculumType;
  branchId: BranchId;
  rememberMe?: boolean;
}): Promise<UserAccountProfile> {
  await applyFirebasePersistence(params.rememberMe !== false);
  const cred = await createUserWithEmailAndPassword(auth, params.email.trim(), params.password);
  await updateProfile(cred.user, { displayName: params.displayName.trim() });
  await sendEmailVerification(cred.user, {
    url: getFirebaseActionContinueUrl(),
    handleCodeInApp: false,
  });
  return loadOrProvisionUserProfile(cred.user, {
    curriculum: params.curriculum,
    branchId: params.branchId,
  });
}

export async function resendFirebaseVerificationEmail(): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first to resend your verification email.');
  }
  await user.reload();
  if (user.emailVerified) {
    return;
  }
  await sendEmailVerification(user, {
    url: getFirebaseActionContinueUrl(),
    handleCodeInApp: false,
  });
}

export async function refreshFirebaseVerificationAndExchange(rememberMe = true): Promise<UserAccountProfile | null> {
  const user = auth.currentUser;
  if (!user) return null;
  await user.reload();
  if (!user.emailVerified) {
    return loadOrProvisionUserProfile(user);
  }
  try {
    const idToken = await user.getIdToken(true);
    const { exchangeFirebaseSessionApi } = await import('./apiService');
    const exchanged = await exchangeFirebaseSessionApi({ idToken, rememberMe });
    return {
      ...exchanged.user,
      emailVerified: true,
      authSource: 'eri_session',
    };
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 401 || status === 403) {
      throw err;
    }
    return loadOrProvisionUserProfile(user);
  }
}

export async function sendFirebasePasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please enter a valid registered email address.');
  }
  try {
    await sendPasswordResetEmail(auth, cleanEmail, {
      url: getFirebaseActionContinueUrl(),
      handleCodeInApp: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Avoid exposing account existence for user-not-found
    if (msg.includes('auth/user-not-found')) {
      return;
    }
    throw err;
  }
}

export async function verifyFirebaseResetCode(oobCode: string): Promise<string> {
  return verifyPasswordResetCode(auth, oobCode.trim());
}

export async function confirmFirebaseReset(oobCode: string, newPassword: string): Promise<void> {
  await confirmPasswordReset(auth, oobCode.trim(), newPassword);
}

export async function applyFirebaseEmailAction(oobCode: string): Promise<void> {
  await applyActionCode(auth, oobCode.trim());
}

export async function logoutSession(): Promise<void> {
  await signOut(auth);
}

export function formatAuthError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  const code = (error as { payload?: { code?: string }; code?: string })?.payload?.code || (error as { code?: string })?.code;
  if (code === 'SESSION_REVOKED' || msg.includes('SESSION_REVOKED')) {
    return 'This session has been revoked. Please sign in again.';
  }
  if (code === 'SESSION_EXPIRED' || msg.includes('SESSION_EXPIRED')) {
    return 'Your session has expired. Please sign in again.';
  }
  if (code === 'SESSION_REPLACED' || msg.includes('SESSION_REPLACED') || msg.includes('replaced by a new device')) {
    return 'Session expired or replaced by a new device. Please sign in again.';
  }
  if (msg.includes('auth/operation-not-allowed')) {
    return 'This Firebase Auth sign-in provider is not enabled yet in Firebase Console (Authentication → Sign-in method).';
  }
  if (msg.includes('auth/invalid-credential') || msg.includes('auth/wrong-password')) {
    return 'Invalid credentials. Please check your details and try again.';
  }
  if (msg.includes('auth/invalid-email')) {
    return 'Please enter a valid email address.';
  }
  if (msg.includes('auth/user-disabled')) {
    return 'This account has been suspended or disabled. Please contact institute administration.';
  }
  if (msg.includes('auth/user-not-found')) {
    return 'No matching account found. Please verify your registered credentials or contact administration.';
  }
  if (msg.includes('auth/email-already-in-use')) {
    return 'An account with this email already exists. Please sign in instead.';
  }
  if (msg.includes('auth/weak-password')) {
    return 'Password is too weak. Use at least 8 characters with uppercase, lowercase, number, and symbol.';
  }
  if (msg.includes('auth/expired-action-code')) {
    return 'This verification or password reset link has expired. Please request a new email link.';
  }
  if (msg.includes('auth/invalid-action-code')) {
    return 'This verification or password reset link is invalid or has already been used. Please request a new link.';
  }
  if (msg.includes('auth/popup-closed-by-user')) {
    return 'Sign-in popup was closed before completing authentication.';
  }
  if (msg.includes('auth/too-many-requests')) {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  return msg;
}

export async function ensureVerifiedSuperAdminSession(): Promise<string> {
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error(
      'Firestore catalog synchronization requires an active verified Firebase Super-Admin session. Please sign in via Google (educationrevolution90@gmail.com) or verified Firebase Super-Admin credentials before syncing.'
    );
  }
  if (!fbUser.emailVerified && !fbUser.phoneNumber) {
    throw new Error('Your Firebase Super-Admin email must be verified before synchronizing Firestore.');
  }

  const uid = fbUser.uid;
  const adminRef = doc(db, 'admins', uid);
  let adminSnap = await getDoc(adminRef);

  const email = (fbUser.email || '').toLowerCase();
  if (!adminSnap.exists() && email === BOOTSTRAP_ADMIN_EMAIL && fbUser.emailVerified) {
    await setDoc(adminRef, {
      uid,
      email: fbUser.email || BOOTSTRAP_ADMIN_EMAIL,
      branchScope: 'all',
      role: 'super_admin',
      active: true,
      createdAt: serverTimestamp(),
    });
    adminSnap = await getDoc(adminRef);
  }

  if (!adminSnap.exists()) {
    throw new Error(
      `Your account (${fbUser.email || uid}) is not registered as a verified Super Admin in Firestore admins/${uid}.`
    );
  }

  const data = adminSnap.data();
  if (data?.active === false || data?.branchScope !== 'all' || (data?.role && data.role !== 'super_admin')) {
    throw new Error(
      'Only an active Super Admin with global branchScope ("all") may synchronize the baseline catalog to Firestore.'
    );
  }

  return uid;
}

