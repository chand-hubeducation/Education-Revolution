import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import {
  applyFirebaseEmailAction,
  canAccessRoute,
  confirmFirebaseReset,
  formatAuthError,
  getDefaultRouteForUser,
  isAdminOrManagerRole,
  loginWithEmail,
  loginWithGoogle,
  logoutSession,
  refreshFirebaseVerificationAndExchange,
  resendFirebaseVerificationEmail,
  sendFirebasePasswordReset,
  verifyFirebaseResetCode,
} from '../services/authService';
import { auth } from '../services/firebase';
import {
  completePasswordResetApi,
  emergencyRecoverAdminApi,
  fetchAdminStatus,
  loginAdminWithMobile,
  loginIndianStudent,
  loginInternationalStudent,
  loginTeacherWithPassword,
  registerInternationalStudent,
  requestAdminSetupOtp,
  requestPasswordResetApi,
  setupSuperAdmin,
  verifyAdminSetupOtp,
} from '../services/apiService';
import { FirebaseActionMode, parseRouteFromUrl } from '../utils/routing';
import { CurriculumType } from '../types';

type RoleTab = 'student' | 'teacher' | 'admin';
type StudentTrack = 'indian' | 'international';
type StudentMode = 'signin' | 'register' | 'forgot';
type IntlMethod = 'email' | 'international_mobile';

const ROLE_INFO: Record<RoleTab, { label: string; hint: string }> = {
  student: {
    label: 'Student',
    hint: 'Sign in with Registered Mobile, Email, or Student ID + Password • Email Password Reset',
  },
  teacher: {
    label: 'Teacher',
    hint: 'Authorized Faculty — Registered Mobile / Email + Password Sign In & Email Recovery',
  },
  admin: {
    label: 'Admin',
    hint: 'Multi-Branch ERP — Super Admin, Admin & Branch Manager Portal',
  },
};

const INTL_COUNTRIES: Array<{ name: string; code: string }> = [
  { name: 'United Arab Emirates', code: '+971' },
  { name: 'United Kingdom', code: '+44' },
  { name: 'Singapore', code: '+65' },
  { name: 'United States', code: '+1' },
  { name: 'Saudi Arabia', code: '+966' },
  { name: 'Qatar', code: '+974' },
  { name: 'Oman', code: '+968' },
  { name: 'Canada', code: '+1' },
  { name: 'Australia', code: '+61' },
];

const GENERIC_RESET_MESSAGE =
  'If an account exists for that email, a password reset link has been sent. Please check your inbox and spam folder.';

function extractResetTokenFromLocation(): string {
  if (typeof window === 'undefined') return '';
  return parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search).resetToken || '';
}

function extractInitialRoleTab(): RoleTab {
  if (typeof window === 'undefined') return 'student';
  const parsed = parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search);
  return parsed.loginPortalHint || 'student';
}

function extractFirebaseActionFromLocation(): { mode?: FirebaseActionMode; oobCode?: string } {
  if (typeof window === 'undefined') return {};
  const parsed = parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search);
  if (parsed.actionMode && parsed.oobCode) {
    return { mode: parsed.actionMode, oobCode: parsed.oobCode };
  }
  return {};
}

function getApiErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'payload' in err) {
    const payload = (err as { payload?: unknown }).payload;
    if (payload && typeof payload === 'object' && 'code' in payload) {
      return String((payload as { code?: unknown }).code || '');
    }
  }
  return '';
}

function evaluatePasswordStrength(pw: string): {
  score: number;
  label: string;
  valid: boolean;
} {
  if (!pw) return { score: 0, label: 'Enter password', valid: false };
  const hasMinLen = pw.length >= 8;
  const hasLower = /[a-z]/.test(pw);
  const hasUpper = /[A-Z]/.test(pw);
  const hasDigit = /\d/.test(pw);
  const hasSpecial = /[^A-Za-z0-9]/.test(pw);
  const score = [hasMinLen, hasLower, hasUpper, hasDigit, hasSpecial].filter(Boolean).length;
  const labels = ['Too weak', 'Weak', 'Fair', 'Almost strong', 'Strong', 'Very strong'];
  return {
    score,
    label: labels[score] || 'Weak',
    valid: hasMinLen && hasLower && hasUpper && hasDigit && hasSpecial,
  };
}

export const LoginPage: React.FC = () => {
  const {
    navigate,
    intendedRoute,
    setIntendedRoute,
    loginInitialMode,
    showToast,
    currentUser,
    setCurrentUser,
    signOut,
    setStudentCurriculum,
    sessionNotice,
    clearSessionNotice,
  } = useApp();

  const [roleTab, setRoleTab] = useState<RoleTab>(extractInitialRoleTab);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [pendingActivationPrompt, setPendingActivationPrompt] = useState<boolean>(false);
  const [unverifiedEmailBanner, setUnverifiedEmailBanner] = useState<string | null>(null);
  const [rememberMe, setRememberMe] = useState<boolean>(true);

  // Student track & mode
  const [studentTrack, setStudentTrack] = useState<StudentTrack>('indian');
  const [studentMode, setStudentMode] = useState<StudentMode>(() =>
    loginInitialMode === 'register' ? 'register' : 'signin'
  );

  useEffect(() => {
    setStudentMode((prev) => {
      if (loginInitialMode === 'register') {
        setStudentTrack('international');
        return 'register';
      }
      return prev === 'register' ? 'signin' : 'signin';
    });
  }, [loginInitialMode]);

  // Indian Student Sign-In State
  const [stuPhone, setStuPhone] = useState('');
  const [stuPassword, setStuPassword] = useState('');
  const [showStuPassword, setShowStuPassword] = useState(false);

  // Firebase Auth Forgot Password State (Student, Teacher, Admin)
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSuccessMessage, setForgotSuccessMessage] = useState<string | null>(null);

  // Firebase Auth Email Action Handler (?mode=resetPassword|verifyEmail&oobCode=...)
  const [initialAction] = useState(extractFirebaseActionFromLocation);
  const [fbActionMode, setFbActionMode] = useState<FirebaseActionMode | null>(initialAction.mode || null);
  const [fbOobCode, setFbOobCode] = useState<string>(initialAction.oobCode || '');
  const [fbActionVerifying, setFbActionVerifying] = useState<boolean>(false);
  const [fbActionError, setFbActionError] = useState<string | null>(null);
  const [fbResetTargetEmail, setFbResetTargetEmail] = useState<string>('');
  const [fbResetNewPassword, setFbResetNewPassword] = useState('');
  const [fbResetConfirmPassword, setFbResetConfirmPassword] = useState('');
  const [showFbResetPassword, setShowFbResetPassword] = useState(false);

  // Optional Admin-Assisted Fallback Recovery & Single-Use Token Completion State
  const [showAdminAssistedFallback, setShowAdminAssistedFallback] = useState(false);
  const [recoveryCountryCode, setRecoveryCountryCode] = useState('+91');
  const [recoveryIdentifier, setRecoveryIdentifier] = useState('');
  const [recoveryNote, setRecoveryNote] = useState('');
  const [recoverySubmittedMsg, setRecoverySubmittedMsg] = useState<string | null>(null);

  const [resetTokenInput, setResetTokenInput] = useState<string>(extractResetTokenFromLocation);
  const [showTokenCompletePanel, setShowTokenCompletePanel] = useState<boolean>(() =>
    Boolean(extractResetTokenFromLocation())
  );
  const [tokenNewPassword, setTokenNewPassword] = useState('');
  const [tokenConfirmPassword, setTokenConfirmPassword] = useState('');
  const [showTokenPassword, setShowTokenPassword] = useState(false);

  // International Student State
  const [intlMethod, setIntlMethod] = useState<IntlMethod>('email');
  const [intlSignInIdentifier, setIntlSignInIdentifier] = useState<'email' | 'mobile'>('email');
  const [intlFullName, setIntlFullName] = useState('');
  const [intlEmail, setIntlEmail] = useState('');
  const [intlCountry, setIntlCountry] = useState('United Arab Emirates');
  const [intlCountryCode, setIntlCountryCode] = useState('+971');
  const [intlPhone, setIntlPhone] = useState('');
  const [intlClass, setIntlClass] = useState('IGCSE Grade 10');
  const [intlSubject, setIntlSubject] = useState('Coordinated Sciences (0654) & Math');
  const [intlLearningMode, setIntlLearningMode] = useState('Live Interactive Online');
  const [intlPassword, setIntlPassword] = useState('');
  const [intlConfirmPassword, setIntlConfirmPassword] = useState('');
  const [showIntlPassword, setShowIntlPassword] = useState(false);

  // Teacher Login & Recovery State
  const [teacherMode, setTeacherMode] = useState<'signin' | 'forgot'>('signin');
  const [teacherIdentifier, setTeacherIdentifier] = useState('');
  const [teacherCountryCode, setTeacherCountryCode] = useState('+91');
  const [teacherPassword, setTeacherPassword] = useState('');
  const [showTeacherPassword, setShowTeacherPassword] = useState(false);

  // Admin Super Admin & Staff Login / Recovery State
  const [adminStatus, setAdminStatus] = useState<{
    loaded: boolean;
    initialized: boolean;
    maskedMobile: string;
    maskedAdminEmail?: string;
    methods?: { emailOtp: boolean; bootstrapKey: boolean; googleBootstrap: boolean };
  }>({ loaded: false, initialized: true, maskedMobile: '+91 ******5754' });
  const [adminMode, setAdminMode] = useState<'signin' | 'forgot'>('signin');
  const [adminPhone, setAdminPhone] = useState('7319785754');
  const [adminLoginIdentifier, setAdminLoginIdentifier] = useState('');
  const [adminFullName, setAdminFullName] = useState('Chand Sir');
  const [adminSetupMethod, setAdminSetupMethod] = useState<'email_otp' | 'alternative'>('email_otp');
  const [adminSetupStep, setAdminSetupStep] = useState<'email' | 'otp' | 'password'>('email');
  const [adminSetupEmail, setAdminSetupEmail] = useState('educationrevolution90@gmail.com');
  const [adminSetupChallengeId, setAdminSetupChallengeId] = useState('');
  const [adminSetupMaskedEmail, setAdminSetupMaskedEmail] = useState('');
  const [adminSetupOtp, setAdminSetupOtp] = useState('');
  const [adminSetupToken, setAdminSetupToken] = useState('');
  const [adminSetupCooldown, setAdminSetupCooldown] = useState(0);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [showAdminConfirmPassword, setShowAdminConfirmPassword] = useState(false);
  const [adminBootstrapKey, setAdminBootstrapKey] = useState('');
  const [adminRecoveryMethod, setAdminRecoveryMethod] = useState<'firebase_email' | 'emergency_key'>('firebase_email');
  const [emergencyIdentifier, setEmergencyIdentifier] = useState('educationrevolution90@gmail.com');
  const [emergencyBootstrapKey, setEmergencyBootstrapKey] = useState('');
  const [emergencyNewPassword, setEmergencyNewPassword] = useState('');
  const [emergencyConfirmPassword, setEmergencyConfirmPassword] = useState('');
  const [showEmergencyPassword, setShowEmergencyPassword] = useState(false);

  useEffect(() => {
    fetchAdminStatus()
      .then((res) => {
        setAdminStatus({
          loaded: true,
          initialized: res.initialized,
          maskedMobile: res.maskedMobile,
          maskedAdminEmail: res.maskedAdminEmail,
          methods: res.methods,
        });
      })
      .catch(() => {
        setAdminStatus((prev) => ({ ...prev, loaded: true }));
      });
  }, []);

  useEffect(() => {
    if (adminSetupCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setAdminSetupCooldown((sec) => (sec > 1 ? sec - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [adminSetupCooldown]);

  // Process Firebase Auth Email Action Links (?mode=resetPassword|verifyEmail&oobCode=...)
  useEffect(() => {
    if (!fbActionMode || !fbOobCode) return;
    let active = true;
    setFbActionVerifying(true);
    setFbActionError(null);

    if (fbActionMode === 'verifyEmail') {
      applyFirebaseEmailAction(fbOobCode)
        .then(async () => {
          if (!active) return;
          setFbActionMode(null);
          setFbOobCode('');
          setUnverifiedEmailBanner(null);
          navigate('login', { replace: true });
          const refreshed = await refreshFirebaseVerificationAndExchange(rememberMe).catch(() => null);
          if (refreshed && refreshed.emailVerified) {
            completeSignIn(refreshed, 'Email verified successfully! Welcome to ERI Portal.');
            return;
          }
          setInfoNotice('Email verified successfully! Please sign in with your credentials.');
          showToast('Email verified! You can now sign in.');
        })
        .catch((err) => {
          if (!active) return;
          setFbActionError(formatAuthError(err));
        })
        .finally(() => {
          if (active) setFbActionVerifying(false);
        });
    } else if (fbActionMode === 'resetPassword') {
      verifyFirebaseResetCode(fbOobCode)
        .then((email) => {
          if (!active) return;
          setFbResetTargetEmail(email);
          setInfoNotice(`Password reset link verified for ${email}. Choose your new password below.`);
        })
        .catch((err) => {
          if (!active) return;
          setFbActionError(formatAuthError(err));
        })
        .finally(() => {
          if (active) setFbActionVerifying(false);
        });
    } else {
      setFbActionVerifying(false);
    }

    return () => {
      active = false;
    };
  }, [fbActionMode, fbOobCode]);

  useEffect(() => {
    const syncFromLocation = () => {
      const parsed = parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search);
      if (parsed.loginPortalHint) {
        setRoleTab(parsed.loginPortalHint);
      }
      if (parsed.resetToken) {
        setResetTokenInput(parsed.resetToken);
        setShowTokenCompletePanel(true);
        setAuthError(null);
        setInfoNotice('One-time password setup link detected. Choose your new strong password below.');
      }
      if (parsed.actionMode && parsed.oobCode) {
        setFbActionMode(parsed.actionMode);
        setFbOobCode(parsed.oobCode);
      }
    };
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('hashchange', syncFromLocation);
    return () => {
      window.removeEventListener('popstate', syncFromLocation);
      window.removeEventListener('hashchange', syncFromLocation);
    };
  }, []);

  const clearFeedback = () => {
    setAuthError(null);
    setInfoNotice(null);
    setPendingActivationPrompt(false);
    setUnverifiedEmailBanner(null);
    setRecoverySubmittedMsg(null);
    setForgotSuccessMessage(null);
    clearSessionNotice();
  };

  const handleSwitchRole = (r: RoleTab) => {
    setRoleTab(r);
    clearFeedback();
    if (r === 'admin') {
      fetchAdminStatus()
        .then((res) =>
          setAdminStatus({
            loaded: true,
            initialized: res.initialized,
            maskedMobile: res.maskedMobile,
            maskedAdminEmail: res.maskedAdminEmail,
            methods: res.methods,
          })
        )
        .catch(() => {});
    }
  };

  const completeSignIn = (user: NonNullable<typeof currentUser>, msg?: string) => {
    clearSessionNotice();
    setCurrentUser(user);
    setStudentCurriculum(user.curriculum === 'igcse' || user.curriculum === 'a_level' ? 'igcse' : 'cbse');
    if (msg) showToast(msg);
    if (intendedRoute && canAccessRoute(intendedRoute, user).allowed) {
      const dest = intendedRoute;
      setIntendedRoute(null);
      navigate(dest);
      return;
    }
    setIntendedRoute(null);
    navigate(getDefaultRouteForUser(user));
  };

  const handleGoogleLogin = async (overrideCurriculum?: CurriculumType) => {
    setBusy(true);
    clearFeedback();
    try {
      const chosenCurriculum = overrideCurriculum || (studentTrack === 'international' ? 'igcse' : 'cbse');
      const profile = await loginWithGoogle(
        {
          curriculum: chosenCurriculum,
          branchId: chosenCurriculum === 'igcse' || chosenCurriculum === 'a_level' ? 'online-global' : 'sobhan',
        },
        rememberMe
      );
      if (roleTab === 'admin' && !isAdminOrManagerRole(profile.role)) {
        await logoutSession().catch(() => {});
        setAuthError('This Google account does not have administrator permissions.');
        return;
      }
      if (roleTab === 'teacher' && profile.role !== 'teacher' && !isAdminOrManagerRole(profile.role)) {
        await logoutSession().catch(() => {});
        setAuthError('This Google account is not authorized as faculty.');
        return;
      }
      completeSignIn(profile, `Signed in as ${profile.displayName} (${profile.role.replace('_', ' ')})`);
    } catch (err) {
      const code = getApiErrorCode(err);
      if (code === 'ADMIN_SETUP_REQUIRED') {
        setRoleTab('admin');
        setInfoNotice(
          'Google identity verified for educationrevolution90@gmail.com. Complete initial Super Admin password setup below.'
        );
      } else {
        setAuthError(formatAuthError(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      await resendFirebaseVerificationEmail();
      setInfoNotice('Verification email sent! Check your inbox and spam folder, then click "I Verified My Email".');
      showToast('Verification email sent.');
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCheckEmailVerified = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      const profile = await refreshFirebaseVerificationAndExchange(rememberMe);
      if (profile && profile.emailVerified) {
        setUnverifiedEmailBanner(null);
        completeSignIn(profile, `Email verified! Welcome, ${profile.displayName}.`);
      } else {
        setAuthError('Your email is still unverified. Click the verification link in your inbox or spam folder first.');
      }
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const tryFirebaseEmailSignIn = async (
    email: string,
    password: string,
    expectedRole: RoleTab
  ): Promise<boolean> => {
    const profile = await loginWithEmail(email, password, rememberMe);
    if (!profile.emailVerified) {
      setUnverifiedEmailBanner(profile.email || email);
      setInfoNotice(
        `Please verify your email (${profile.email || email}) using the link in your inbox before accessing the portal.`
      );
      return false;
    }
    if (expectedRole === 'admin' && !isAdminOrManagerRole(profile.role)) {
      await logoutSession().catch(() => {});
      throw new Error('Invalid administrator credentials.');
    }
    if (expectedRole === 'teacher' && profile.role !== 'teacher') {
      await logoutSession().catch(() => {});
      throw new Error('Invalid faculty credentials.');
    }
    if (expectedRole === 'student' && profile.role !== 'student' && profile.role !== 'international_student') {
      await logoutSession().catch(() => {});
      throw new Error('Invalid credentials.');
    }
    completeSignIn(profile, `Welcome back, ${profile.displayName}!`);
    return true;
  };

  // ============================================================================
  // NORMAL STUDENT SIGN IN (MOBILE / EMAIL / STUDENT ID / ROLL NO + PASSWORD)
  // ============================================================================

  const handleIndianSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const raw = stuPhone.trim();
    if (!raw || !stuPassword) {
      setAuthError('Enter your registered mobile number, email, or Student ID / Roll No, and password.');
      return;
    }
    setBusy(true);
    try {
      const res = await loginIndianStudent({
        countryCode: '+91',
        identifier: raw,
        password: stuPassword,
        rememberMe,
      });
      completeSignIn(res.user, `Welcome back, ${res.user.displayName}!`);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (raw.includes('@') && (status === 401 || status === 404)) {
        try {
          await tryFirebaseEmailSignIn(raw, stuPassword, 'student');
          return;
        } catch (fbErr) {
          setAuthError(formatAuthError(fbErr));
          return;
        }
      }
      const code = getApiErrorCode(err);
      const message = formatAuthError(err);
      setAuthError(message);
      if (code === 'ACCOUNT_PENDING_ACTIVATION' || message.toLowerCase().includes('pending first-time activation')) {
        setPendingActivationPrompt(true);
      }
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // FIREBASE AUTH FORGOT PASSWORD & INLINE ACTION LINK COMPLETION
  // ============================================================================

  const handleFirebaseForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanEmail = forgotEmail.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('Enter a valid registered email address to receive your password reset link.');
      return;
    }
    setBusy(true);
    try {
      await sendFirebasePasswordReset(cleanEmail);
      setForgotSuccessMessage(GENERIC_RESET_MESSAGE);
      setInfoNotice(GENERIC_RESET_MESSAGE);
      showToast('Password reset instructions processed.');
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmFirebaseResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const strength = evaluatePasswordStrength(fbResetNewPassword);
    if (!strength.valid) {
      setAuthError('New password must be 8+ characters with uppercase, lowercase, a number, and a special character.');
      return;
    }
    if (fbResetNewPassword !== fbResetConfirmPassword) {
      setAuthError('New password and Confirm Password do not match.');
      return;
    }
    setBusy(true);
    try {
      await confirmFirebaseReset(fbOobCode, fbResetNewPassword);
      setFbResetNewPassword('');
      setFbResetConfirmPassword('');
      setFbOobCode('');
      setFbActionMode(null);
      setFbResetTargetEmail('');
      navigate('login', { replace: true });
      setInfoNotice('Password reset successful! Please sign in with your new password.');
      showToast('Password updated! Sign in with your new password.');
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // ADMIN-ASSISTED FALLBACK RECOVERY & ONE-TIME TOKEN HANDLERS
  // ============================================================================

  const handleSubmitRecoveryRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanId = recoveryIdentifier.trim();
    if (cleanId.length < 3) {
      setAuthError('Enter your registered mobile number, email address, or Student ID.');
      return;
    }
    setBusy(true);
    try {
      const res = await requestPasswordResetApi({
        identifier: cleanId,
        countryCode: recoveryCountryCode,
        note: recoveryNote.trim() || undefined,
      });
      setRecoverySubmittedMsg(res.message);
      setRecoveryNote('');
      showToast('Password recovery request logged for administrator verification.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to submit recovery request.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteTokenReset = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!resetTokenInput.trim()) {
      setAuthError('Paste your single-use approval token from the administrator link.');
      return;
    }
    const strength = evaluatePasswordStrength(tokenNewPassword);
    if (!strength.valid) {
      setAuthError(
        'New password must be 8+ characters with uppercase, lowercase, a number, and a special character.'
      );
      return;
    }
    if (tokenNewPassword !== tokenConfirmPassword) {
      setAuthError('New password and confirmation do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await completePasswordResetApi({
        resetToken: resetTokenInput.trim(),
        newPassword: tokenNewPassword,
        confirmPassword: tokenConfirmPassword,
      });
      setTokenNewPassword('');
      setTokenConfirmPassword('');
      setResetTokenInput('');
      setShowTokenCompletePanel(false);
      navigate('login', { replace: true });
      if (res.role === 'teacher') setRoleTab('teacher');
      else if (res.role === 'super_admin' || res.role === 'admin' || res.role === 'branch_manager') setRoleTab('admin');
      else setRoleTab('student');
      setInfoNotice(res.message);
      showToast(res.message);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to complete password setup.');
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // INTERNATIONAL STUDENT HANDLERS
  // ============================================================================

  const handleIntlSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!intlPassword) {
      setAuthError('Enter your password.');
      return;
    }
    setBusy(true);
    try {
      const res =
        intlSignInIdentifier === 'email'
          ? await loginInternationalStudent({ email: intlEmail.trim(), password: intlPassword, rememberMe })
          : await loginInternationalStudent({
              countryCode: intlCountryCode,
              phoneNumber: intlPhone.replace(/\D/g, ''),
              password: intlPassword,
              rememberMe,
            });
      completeSignIn(res.user, `Welcome to ERI Global Portal, ${res.user.displayName}!`);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (intlSignInIdentifier === 'email' && intlEmail.includes('@') && (status === 401 || status === 404)) {
        try {
          await tryFirebaseEmailSignIn(intlEmail.trim(), intlPassword, 'student');
          return;
        } catch (fbErr) {
          setAuthError(formatAuthError(fbErr));
          return;
        }
      }
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleIntlRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!intlFullName.trim()) {
      setAuthError('Enter your full name.');
      return;
    }
    const cleanDigits = intlPhone.replace(/\D/g, '');
    if (cleanDigits.length < 7) {
      setAuthError('Enter a valid mobile number (used strictly for Institute / WhatsApp communication).');
      return;
    }
    const strength = evaluatePasswordStrength(intlPassword);
    if (!strength.valid) {
      setAuthError(
        'Password must be 8+ characters with uppercase, lowercase, a number, and a special character.'
      );
      return;
    }
    if (intlPassword !== intlConfirmPassword) {
      setAuthError('Password and Confirm Password do not match.');
      return;
    }

    setBusy(true);
    try {
      const res = await registerInternationalStudent({
        method: intlMethod,
        fullName: intlFullName.trim(),
        email: intlEmail.trim() || undefined,
        country: intlCountry,
        countryCode: intlCountryCode,
        phoneNumber: cleanDigits,
        classId: intlClass,
        subject: intlSubject,
        learningMode: intlLearningMode,
        password: intlPassword,
        confirmPassword: intlConfirmPassword,
      });
      completeSignIn({ ...res.user, authSource: 'eri_session' }, `International account created (${res.studentId}).`);
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // TEACHER & SUPER ADMIN HANDLERS
  // ============================================================================

  const handleTeacherPasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const raw = teacherIdentifier.trim();
    if (!raw || !teacherPassword) {
      setAuthError('Enter your registered faculty mobile number (or email) and password.');
      return;
    }
    setBusy(true);
    try {
      const res = await loginTeacherWithPassword({
        identifier: raw,
        countryCode: teacherCountryCode,
        password: teacherPassword,
        rememberMe,
      });
      completeSignIn(res.user, `Signed in as ${res.user.displayName} (Faculty)`);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (raw.includes('@') && (status === 401 || status === 404)) {
        try {
          await tryFirebaseEmailSignIn(raw, teacherPassword, 'teacher');
          return;
        } catch (fbErr) {
          setAuthError(formatAuthError(fbErr));
          return;
        }
      }
      const code = getApiErrorCode(err);
      const message = formatAuthError(err);
      setAuthError(message);
      if (code === 'ACCOUNT_PENDING_ACTIVATION' || message.toLowerCase().includes('pending first-time activation')) {
        setPendingActivationPrompt(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAdminSendSetupOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    clearFeedback();
    const cleanEmail = adminSetupEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('Enter the authorized Super Admin Gmail address.');
      return;
    }
    setBusy(true);
    try {
      const res = await requestAdminSetupOtp({ email: cleanEmail });
      setAdminSetupChallengeId(res.challengeId);
      setAdminSetupMaskedEmail(res.maskedEmail);
      setAdminSetupOtp('');
      setAdminSetupToken('');
      setAdminSetupCooldown(res.cooldownSeconds || 60);
      setAdminSetupStep('otp');
      setInfoNotice(`6-digit verification code sent to ${res.maskedEmail}. Expires in 5 minutes.`);
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAdminVerifySetupOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanOtp = adminSetupOtp.replace(/\D/g, '').slice(0, 6);
    if (!adminSetupChallengeId || cleanOtp.length !== 6) {
      setAuthError('Enter the 6-digit verification code sent to your authorized Gmail.');
      return;
    }
    setBusy(true);
    try {
      const res = await verifyAdminSetupOtp({
        email: adminSetupEmail.trim().toLowerCase(),
        challengeId: adminSetupChallengeId,
        otpCode: cleanOtp,
      });
      setAdminSetupToken(res.setupToken);
      setAdminSetupMaskedEmail(res.maskedEmail);
      setAdminSetupStep('password');
      setInfoNotice(`Verified ${res.maskedEmail}. Create your permanent Super Admin password below.`);
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAdminSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const strength = evaluatePasswordStrength(adminPassword);
    if (!strength.valid) {
      setAuthError(
        'Admin password must be 8+ characters with uppercase, lowercase, a number, and a special character.'
      );
      return;
    }
    if (adminPassword !== adminConfirmPassword) {
      setAuthError('Password and Confirm Password do not match.');
      return;
    }

    if (adminSetupMethod === 'email_otp') {
      if (!adminSetupToken) {
        setAuthError('Verify the 6-digit Gmail OTP first to unlock permanent password setup.');
        setAdminSetupStep('email');
        return;
      }
      setBusy(true);
      try {
        const cleanDigits = adminPhone.replace(/\D/g, '');
        const res = await setupSuperAdmin({
          email: adminSetupEmail.trim().toLowerCase(),
          countryCode: '+91',
          phoneNumber: cleanDigits || undefined,
          fullName: adminFullName.trim() || 'Chand Sir',
          password: adminPassword,
          confirmPassword: adminConfirmPassword,
          setupToken: adminSetupToken,
          rememberMe,
        });
        setAdminStatus((prev) => ({ ...prev, loaded: true, initialized: true, maskedMobile: '+91 ******5754' }));
        setAdminSetupToken('');
        setAdminSetupOtp('');
        setAdminSetupChallengeId('');
        completeSignIn(res.user, 'Super Admin account activated and signed in.');
      } catch (err) {
        setAuthError(formatAuthError(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    const fbEmail = auth.currentUser?.email?.toLowerCase();
    let firebaseIdToken: string | undefined;
    if (fbEmail === 'educationrevolution90@gmail.com' && auth.currentUser) {
      try {
        firebaseIdToken = await auth.currentUser.getIdToken();
      } catch {
        firebaseIdToken = undefined;
      }
    }

    const hasKey = Boolean(adminBootstrapKey.trim());
    if (!hasKey && !firebaseIdToken) {
      setAuthError(
        'Verify your Super Admin identity first by signing in via Google (educationrevolution90@gmail.com) or entering the server ADMIN_BOOTSTRAP_KEY.'
      );
      return;
    }

    setBusy(true);
    try {
      const res = await setupSuperAdmin({
        countryCode: '+91',
        phoneNumber: adminPhone.replace(/\D/g, ''),
        fullName: adminFullName.trim() || 'Chand Sir',
        password: adminPassword,
        confirmPassword: adminConfirmPassword,
        bootstrapKey: hasKey ? adminBootstrapKey.trim() : undefined,
        firebaseIdToken,
        rememberMe,
      });
      setAdminStatus((prev) => ({ ...prev, loaded: true, initialized: true, maskedMobile: '+91 ******5754' }));
      completeSignIn(res.user, 'Super Admin account initialized and signed in.');
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAdminMobileLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const trimmed = adminLoginIdentifier.trim();
    if (!trimmed || !adminPassword) {
      setAuthError('Enter administrator email address (or verified mobile number) and password.');
      return;
    }
    setBusy(true);
    try {
      const res = trimmed.includes('@')
        ? await loginAdminWithMobile({ identifier: trimmed, password: adminPassword, rememberMe })
        : await loginAdminWithMobile({
            countryCode: '+91',
            phoneNumber: trimmed.replace(/\D/g, ''),
            password: adminPassword,
            rememberMe,
          });
      const roleLabel =
        res.user.role === 'branch_manager'
          ? 'Branch Manager'
          : res.user.role === 'super_admin'
          ? 'Super Admin'
          : 'Administrator';
      completeSignIn(res.user, `Signed in as ${res.user.displayName} (${roleLabel})`);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (trimmed.includes('@') && (status === 401 || status === 404)) {
        try {
          await tryFirebaseEmailSignIn(trimmed, adminPassword, 'admin');
          return;
        } catch (fbErr) {
          setAuthError(formatAuthError(fbErr));
          return;
        }
      }
      const code = getApiErrorCode(err);
      const message = formatAuthError(err);
      setAuthError(message);
      if (code === 'ACCOUNT_PENDING_ACTIVATION') {
        setPendingActivationPrompt(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAdminEmergencyRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!emergencyIdentifier.trim() || !emergencyBootstrapKey.trim()) {
      setAuthError('Enter your registered Super Admin email/mobile and server ADMIN_BOOTSTRAP_KEY.');
      return;
    }
    const strength = evaluatePasswordStrength(emergencyNewPassword);
    if (!strength.valid) {
      setAuthError(
        'New Super Admin password must be 8+ characters with uppercase, lowercase, a number, and a special character.'
      );
      return;
    }
    if (emergencyNewPassword !== emergencyConfirmPassword) {
      setAuthError('New password and Confirm Password do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await emergencyRecoverAdminApi({
        identifier: emergencyIdentifier.trim(),
        countryCode: '+91',
        bootstrapKey: emergencyBootstrapKey.trim(),
        newPassword: emergencyNewPassword,
        confirmPassword: emergencyConfirmPassword,
      });
      setEmergencyBootstrapKey('');
      setEmergencyNewPassword('');
      setEmergencyConfirmPassword('');
      setAdminPassword('');
      setAdminMode('signin');
      setAdminRecoveryMethod('firebase_email');
      setInfoNotice(res.message || 'Super Admin password recovered. Sign in with your new password.');
      showToast('Emergency recovery complete! All prior Super Admin sessions revoked.');
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const intlPwStrength = evaluatePasswordStrength(intlPassword);
  const adminPwStrength = evaluatePasswordStrength(adminPassword);
  const emergencyPwStrength = evaluatePasswordStrength(emergencyNewPassword);
  const tokenPwStrength = evaluatePasswordStrength(tokenNewPassword);
  const fbResetPwStrength = evaluatePasswordStrength(fbResetNewPassword);

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-light-background overflow-x-hidden">
      {/* Left Brand Panel */}
      <div className="lg:col-span-5 bg-light-primary text-light-on-primary p-6 sm:p-10 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <SafeImage
              src={IMAGES.logo}
              alt="Education Revolution Institute Logo"
              className="w-11 h-11 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <p className="font-display text-lg leading-tight tracking-wide uppercase">
                Education Revolution Institute
              </p>
              <p className="font-label text-xs text-light-primary-container/80">
                Darbhanga &amp; Global Online Academy
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            <span className="inline-block px-3 py-1 rounded-full bg-light-on-primary/10 text-dark-primary font-label text-xs font-semibold">
              Unified Portal • 2026 Academic Session
            </span>
            <h1 className="font-display text-headline-lg sm:text-display-md leading-tight">
              Shape Your Future Today
            </h1>
            <p className="text-body-md text-light-primary-container/90">
              One unified platform connecting students, faculty, and institute administration across Sobhan, Allalpatti,
              and International Online batches.
            </p>
          </div>

          {/* Authentic Classroom Photograph Showcase */}
          <figure className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-label text-[11px] font-semibold uppercase tracking-wider text-light-primary-container/90">
                Inside Education Revolution Institute
              </span>
              <span className="font-mono text-[10px] text-dark-primary/90">Sobhan • Darbhanga</span>
            </div>
            <div className="relative rounded-2xl overflow-hidden border border-light-on-primary/20 shadow-xl bg-[#0A1E38] aspect-[16/9] max-h-48 sm:max-h-56 lg:max-h-60 w-full">
              <SafeImage
                src={IMAGES.smartBoardHeart}
                alt="Instructor teaching Human Heart anatomy on an interactive smart board inside Education Revolution Institute classroom with seated students"
                className="w-full h-full object-cover object-center"
                fallbackText="ERI Smart Classroom"
              />
              <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#0F294A]/95 via-[#0F294A]/55 to-transparent pointer-events-none" />
              <figcaption className="absolute inset-x-0 bottom-0 px-4 py-2.5 flex items-center justify-between gap-2">
                <span className="font-label text-xs font-semibold text-white tracking-wide">
                  Real Classrooms. Real Teachers. Real Learning.
                </span>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded bg-white/15 backdrop-blur-xs font-mono text-[10px] text-light-primary-container shrink-0">
                  Smart Board Studio
                </span>
              </figcaption>
            </div>
          </figure>

          <div className="hidden md:block space-y-3 pt-1">
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-dark-primary mt-0.5">cast_for_education</span>
              <div>
                <p className="font-title text-sm font-bold">Smart Digital Classrooms &amp; Live Whiteboard</p>
                <p className="text-xs text-light-primary-container/80">
                  Interactive 3D biology diagrams, atomic lab &amp; live physics simulations.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-dark-primary mt-0.5">fact_check</span>
              <div>
                <p className="font-title text-sm font-bold">Proctored CBT Exams &amp; Video Analytics</p>
                <p className="text-xs text-light-primary-container/80">
                  Strict timed MCQ + subjective testing with automated performance insights.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-dark-primary mt-0.5">science</span>
              <div>
                <p className="font-title text-sm font-bold">2D / 3D Virtual Science Laboratory</p>
                <p className="text-xs text-light-primary-container/80">
                  Hands-on Physics, Chemistry, and Biology models for Classes 4–12.
                </p>
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => navigate('home')}
          className="inline-flex items-center gap-2 min-h-[44px] text-xs font-label font-semibold text-light-primary-container hover:text-light-on-primary cursor-pointer w-fit"
        >
          <span className="material-symbols-outlined text-base">arrow_back</span>
          <span>Back to Public Homepage</span>
        </button>
      </div>

      {/* Right Auth Panel */}
      <div className="lg:col-span-7 flex items-center justify-center p-4 sm:p-8 lg:p-10">
        <div className="w-full max-w-lg bg-light-surface-container-lowest border border-light-outline-variant/70 rounded-2xl p-5 sm:p-7 shadow-sm space-y-5">
          <div>
            <p className="font-label text-[11px] font-bold uppercase tracking-wider text-light-secondary">
              Education Revolution Institute
            </p>
            <h2 className="font-display text-headline-md text-light-primary">Sign In to ERI Portal</h2>
            <p className="text-body-md text-light-on-surface-variant mt-1">{ROLE_INFO[roleTab].hint}</p>
          </div>

          {currentUser && (
            <div className="rounded-xl bg-success-container/50 border border-success/30 p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-on-success-container">
                  Signed in: {currentUser.displayName} ({currentUser.role})
                  {currentUser.studentId ? ` • ${currentUser.studentId}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="text-light-error font-semibold underline cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
              <button
                type="button"
                onClick={() => navigate(getDefaultRouteForUser(currentUser))}
                className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
              >
                Continue to {currentUser.role.replace('_', ' ')} Workspace →
              </button>
            </div>
          )}

          {/* Role Guidance Switcher */}
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-light-surface-container">
            {(['student', 'teacher', 'admin'] as RoleTab[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => handleSwitchRole(r)}
                className={`min-h-[44px] rounded-md font-label text-xs font-semibold transition-colors cursor-pointer ${
                  roleTab === r
                    ? 'bg-light-primary text-light-on-primary shadow-xs'
                    : 'text-light-on-surface-variant hover:text-light-primary'
                }`}
              >
                {ROLE_INFO[r].label}
              </button>
            ))}
          </div>

          {sessionNotice && (
            <div
              role="status"
              className="rounded-lg bg-warning-container/70 border border-warning/40 p-3 text-xs text-on-warning-container flex items-start justify-between gap-2"
            >
              <span>{sessionNotice}</span>
              <button
                type="button"
                onClick={clearSessionNotice}
                className="text-light-primary hover:opacity-80 cursor-pointer shrink-0"
                aria-label="Dismiss session notice"
              >
                <span className="material-symbols-outlined text-base">close</span>
              </button>
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="rounded-lg bg-light-error-container/70 border border-light-error/30 p-3 text-xs text-light-on-error-container space-y-2"
            >
              <p>{authError}</p>
              {pendingActivationPrompt && (
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setShowTokenCompletePanel(true);
                  }}
                  className="px-3 min-h-[36px] rounded-md bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
                >
                  Enter Admin Activation Link / Token →
                </button>
              )}
            </div>
          )}

          {unverifiedEmailBanner && (
            <div className="rounded-xl bg-warning-container/50 border border-warning/40 p-3.5 text-xs space-y-2.5">
              <div className="space-y-1">
                <p className="font-semibold text-light-primary">Email Verification Required</p>
                <p className="text-[11px] text-light-on-surface-variant leading-relaxed">
                  Please verify <strong>{unverifiedEmailBanner}</strong> via the verification link in your inbox or
                  spam folder before entering the portal.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCheckEmailVerified()}
                  className="flex-1 min-h-[38px] px-3 rounded-lg bg-light-primary text-light-on-primary font-label font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {busy ? 'Checking...' : 'I Verified My Email'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleResendVerification()}
                  className="min-h-[38px] px-3 rounded-lg border border-light-primary text-light-primary font-label font-semibold disabled:opacity-60 cursor-pointer"
                >
                  Resend Verification Email
                </button>
              </div>
            </div>
          )}

          {infoNotice && (
            <div className="rounded-lg bg-light-primary-container/50 border border-light-secondary/30 p-3 text-xs text-light-primary">
              {infoNotice}
            </div>
          )}

          {/* Inline Firebase Password Reset Link Handler (?mode=resetPassword&oobCode=...) */}
          {fbActionMode === 'resetPassword' && fbOobCode && (
            <div className="rounded-xl bg-light-primary-container/30 border border-light-secondary/50 p-4 space-y-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-title text-sm font-bold text-light-primary">Set New Account Password</h3>
                  <p className="text-[11px] text-light-on-surface-variant">
                    {fbResetTargetEmail
                      ? `Updating password for ${fbResetTargetEmail}`
                      : 'Verifying your Firebase password reset link...'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setFbActionMode(null);
                    setFbOobCode('');
                    setFbActionError(null);
                    navigate('login', { replace: true });
                  }}
                  className="text-light-outline hover:text-light-primary cursor-pointer"
                  aria-label="Close Firebase password reset panel"
                >
                  <span className="material-symbols-outlined text-base">close</span>
                </button>
              </div>

              {fbActionVerifying ? (
                <div className="py-4 text-center text-light-on-surface-variant">Validating secure reset link...</div>
              ) : fbActionError ? (
                <div className="space-y-2.5">
                  <p className="text-light-error font-medium">{fbActionError}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setFbActionMode(null);
                      setFbOobCode('');
                      setFbActionError(null);
                      navigate('login', { replace: true });
                      if (roleTab === 'student') setStudentMode('forgot');
                      else if (roleTab === 'teacher') setTeacherMode('forgot');
                      else setAdminMode('forgot');
                    }}
                    className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
                  >
                    Request a New Password Reset Link
                  </button>
                </div>
              ) : (
                <form onSubmit={handleConfirmFirebaseResetSubmit} className="space-y-3">
                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      New Strong Password (8+ chars, upper, lower, digit &amp; symbol) *
                    </label>
                    <div className="relative">
                      <input
                        type={showFbResetPassword ? 'text' : 'password'}
                        required
                        value={fbResetNewPassword}
                        onChange={(e) => setFbResetNewPassword(e.target.value)}
                        placeholder="Create strong password"
                        className="w-full min-h-[42px] px-3 pr-10 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowFbResetPassword((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-light-outline cursor-pointer"
                        aria-label="Toggle new password visibility"
                      >
                        <span className="material-symbols-outlined text-base">
                          {showFbResetPassword ? 'visibility_off' : 'visibility'}
                        </span>
                      </button>
                    </div>
                    <p className="text-[11px] text-light-on-surface-variant mt-1">
                      Strength: <strong>{fbResetPwStrength.label}</strong>
                    </p>
                  </div>
                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      Confirm New Password *
                    </label>
                    <input
                      type="password"
                      required
                      value={fbResetConfirmPassword}
                      onChange={(e) => setFbResetConfirmPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[42px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                  >
                    {busy ? 'Saving Password...' : 'Save New Password'}
                  </button>
                </form>
              )}
            </div>
          )}

          {fbActionMode === 'verifyEmail' && fbActionError && (
            <div className="rounded-xl bg-light-error-container/60 border border-light-error/30 p-3.5 text-xs space-y-2">
              <p className="font-semibold text-light-on-error-container">{fbActionError}</p>
              <button
                type="button"
                onClick={() => {
                  setFbActionMode(null);
                  setFbOobCode('');
                  setFbActionError(null);
                  navigate('login', { replace: true });
                }}
                className="text-[11px] font-semibold text-light-primary underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Single-Use Admin Approval Token Completion Panel */}
          {showTokenCompletePanel && (
            <form
              onSubmit={handleCompleteTokenReset}
              className="rounded-xl bg-light-primary-container/30 border border-light-secondary/50 p-4 space-y-3 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-title text-sm font-bold text-light-primary">
                    Set New Account Password (Single-Use Approval Link)
                  </h3>
                  <p className="text-[11px] text-light-on-surface-variant">
                    Your password is hashed directly with PBKDF2-SHA256 on the server; no administrator can view it.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowTokenCompletePanel(false);
                    setResetTokenInput('');
                    navigate('login', { replace: true });
                  }}
                  className="text-light-outline hover:text-light-primary cursor-pointer"
                  aria-label="Close password setup panel"
                >
                  <span className="material-symbols-outlined text-base">close</span>
                </button>
              </div>

              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">
                  Single-Use Approval Token *
                </label>
                <input
                  type="text"
                  value={resetTokenInput}
                  onChange={(e) => setResetTokenInput(e.target.value)}
                  placeholder="Paste single-use token from admin link"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
                />
              </div>

              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">
                  Choose Strong Password (8+ chars, upper, lower, digit &amp; symbol) *
                </label>
                <div className="relative">
                  <input
                    type={showTokenPassword ? 'text' : 'password'}
                    value={tokenNewPassword}
                    onChange={(e) => setTokenNewPassword(e.target.value)}
                    placeholder="Create strong password"
                    className="w-full min-h-[42px] px-3 pr-10 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTokenPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-light-outline cursor-pointer"
                    aria-label="Toggle new password visibility"
                  >
                    <span className="material-symbols-outlined text-base">
                      {showTokenPassword ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
                <p className="text-[11px] text-light-on-surface-variant mt-1">
                  Strength: <strong>{tokenPwStrength.label}</strong>
                </p>
              </div>

              <div>
                <label className="block font-label font-semibold text-light-primary mb-1">Confirm Password *</label>
                <input
                  type="password"
                  value={tokenConfirmPassword}
                  onChange={(e) => setTokenConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full min-h-[42px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
              >
                {busy ? 'Saving Password...' : 'Save Strong Password & Complete Setup'}
              </button>
            </form>
          )}

          {/* ================================================================
              STUDENT TAB
              ================================================================ */}
          {roleTab === 'student' && (
            <div className="space-y-4">
              {/* Indian vs International Track Switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg border border-light-outline-variant/60 bg-light-surface">
                <button
                  type="button"
                  onClick={() => {
                    setStudentTrack('indian');
                    if (studentMode === 'register') setStudentMode('signin');
                    clearFeedback();
                  }}
                  className={`min-h-[40px] rounded-md font-label text-xs font-semibold cursor-pointer ${
                    studentTrack === 'indian'
                      ? 'bg-light-secondary text-light-on-secondary'
                      : 'text-light-on-surface-variant hover:text-light-primary'
                  }`}
                >
                  Indian Student (+91)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStudentTrack('international');
                    clearFeedback();
                  }}
                  className={`min-h-[40px] rounded-md font-label text-xs font-semibold cursor-pointer ${
                    studentTrack === 'international'
                      ? 'bg-light-secondary text-light-on-secondary'
                      : 'text-light-on-surface-variant hover:text-light-primary'
                  }`}
                >
                  International (Global)
                </button>
              </div>

              {/* Mode Switcher */}
              <div className="flex flex-wrap gap-2 text-xs">
                {(studentTrack === 'indian'
                  ? [
                      { id: 'signin' as StudentMode, label: 'Sign In' },
                      { id: 'forgot' as StudentMode, label: 'Forgot Password' },
                    ]
                  : [
                      { id: 'signin' as StudentMode, label: 'Sign In' },
                      { id: 'register' as StudentMode, label: 'Global Registration' },
                      { id: 'forgot' as StudentMode, label: 'Forgot Password' },
                    ]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setStudentMode(m.id);
                      setShowAdminAssistedFallback(false);
                      clearFeedback();
                    }}
                    className={`px-3 min-h-[36px] rounded-full font-label font-semibold cursor-pointer ${
                      studentMode === m.id
                        ? 'bg-light-primary text-light-on-primary'
                        : 'bg-light-surface-container text-light-on-surface-variant hover:text-light-primary'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* INDIAN STUDENT SIGN IN */}
              {studentTrack === 'indian' && studentMode === 'signin' && (
                <div className="space-y-4">
                  <form onSubmit={handleIndianSignIn} className="space-y-3">
                    <div>
                      <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                        Mobile Number, Email, or Student ID / Roll No
                      </label>
                      <div className="flex gap-2">
                        <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono text-xs font-bold text-light-primary">
                          +91 / ID
                        </span>
                        <input
                          type="text"
                          value={stuPhone}
                          onChange={(e) => setStuPhone(e.target.value)}
                          placeholder="10-digit mobile, email, or ERI-2026-..."
                          className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block font-label text-xs font-semibold text-light-primary">Password</label>
                        <button
                          type="button"
                          onClick={() => {
                            setStudentMode('forgot');
                            if (stuPhone.includes('@')) setForgotEmail(stuPhone.trim());
                            clearFeedback();
                          }}
                          className="text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                        >
                          Forgot Password?
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          type={showStuPassword ? 'text' : 'password'}
                          value={stuPassword}
                          onChange={(e) => setStuPassword(e.target.value)}
                          placeholder="Enter your personal password"
                          className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowStuPassword((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline hover:text-light-primary cursor-pointer"
                          aria-label="Toggle password visibility"
                        >
                          <span className="material-symbols-outlined text-lg">
                            {showStuPassword ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-light-on-surface-variant">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                        />
                        <span>Remember me (stay signed in)</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setShowTokenCompletePanel(true);
                          clearFeedback();
                        }}
                        className="font-semibold text-light-primary hover:underline cursor-pointer"
                      >
                        Use Admin Activation Token
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-sm font-semibold hover:bg-light-secondary transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      {busy ? 'Signing In...' : 'Sign In to Student Portal'}
                    </button>
                  </form>

                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 text-[11px] flex items-center justify-between gap-2">
                    <span className="text-light-on-surface-variant">New to ERI and not enrolled yet?</span>
                    <button
                      type="button"
                      onClick={() => navigate('home')}
                      className="font-label font-semibold text-light-secondary hover:underline shrink-0 cursor-pointer"
                    >
                      Submit Admission Enquiry →
                    </button>
                  </div>

                  <div className="relative flex items-center py-0.5">
                    <div className="flex-grow border-t border-light-outline-variant/60" />
                    <span className="px-3 text-[11px] font-label text-light-outline uppercase">Or Google</span>
                    <div className="flex-grow border-t border-light-outline-variant/60" />
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGoogleLogin('cbse')}
                    className="w-full min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container transition-colors flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-base">verified_user</span>
                    <span>Continue with Google (CBSE / ICSE Student)</span>
                  </button>
                </div>
              )}

              {/* STUDENT FORGOT PASSWORD VIA FIREBASE AUTH EMAIL RESET (+ ADMIN-ASSISTED FALLBACK) */}
              {studentMode === 'forgot' && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-1">
                    <p className="font-semibold text-light-primary">Reset Student Password</p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      Enter your registered email address to receive a secure Firebase password reset link in your
                      inbox or spam folder.
                    </p>
                  </div>

                  {forgotSuccessMessage ? (
                    <div className="rounded-lg bg-success-container/50 border border-success/30 p-3 text-on-success-container space-y-2">
                      <p className="font-medium">{forgotSuccessMessage}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setStudentMode('signin');
                          clearFeedback();
                        }}
                        className="font-label font-semibold text-light-primary underline cursor-pointer"
                      >
                        ← Back to Student Sign In
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleFirebaseForgotSubmit} className="space-y-3">
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Registered Email Address *
                        </label>
                        <input
                          type="email"
                          required
                          value={forgotEmail}
                          onChange={(e) => setForgotEmail(e.target.value)}
                          placeholder="student@gmail.com"
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Sending Reset Link...' : 'Send Password Reset Link →'}
                      </button>
                    </form>
                  )}

                  {/* Collapsible Admin-Assisted Fallback */}
                  <div className="pt-2 border-t border-light-outline-variant/50 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAdminAssistedFallback((v) => !v)}
                        className="text-[11px] text-light-on-surface-variant hover:text-light-primary underline cursor-pointer"
                      >
                        {showAdminAssistedFallback
                          ? 'Hide Admin-Assisted Recovery'
                          : 'No email on account? Request Admin-Assisted Recovery'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTokenCompletePanel(true)}
                        className="text-[11px] text-light-secondary font-semibold hover:underline cursor-pointer"
                      >
                        Have Admin Approval Token? →
                      </button>
                    </div>

                    {showAdminAssistedFallback && (
                      <form onSubmit={handleSubmitRecoveryRequest} className="space-y-2.5 pt-1">
                        {recoverySubmittedMsg && (
                          <div className="rounded-lg bg-success-container/50 border border-success/30 p-2.5 text-on-success-container font-medium">
                            {recoverySubmittedMsg}
                          </div>
                        )}
                        <div className="flex gap-2">
                          <select
                            value={recoveryCountryCode}
                            onChange={(e) => setRecoveryCountryCode(e.target.value)}
                            className="min-h-[40px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono font-bold text-xs"
                          >
                            <option value="+91">+91</option>
                            {INTL_COUNTRIES.map((c) => (
                              <option key={c.name} value={c.code}>
                                {c.code}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={recoveryIdentifier}
                            onChange={(e) => setRecoveryIdentifier(e.target.value)}
                            placeholder="Mobile, email, or ERI-2026-..."
                            className="flex-1 min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                          />
                        </div>
                        <input
                          type="text"
                          value={recoveryNote}
                          onChange={(e) => setRecoveryNote(e.target.value)}
                          placeholder="Verification note for admin (optional)"
                          className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full min-h-[40px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary hover:bg-light-surface-container disabled:opacity-60 cursor-pointer"
                        >
                          {busy ? 'Submitting...' : 'Submit Admin Recovery Request'}
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              )}

              {/* INTERNATIONAL STUDENT: SIGN IN */}
              {studentTrack === 'international' && studentMode === 'signin' && (
                <div className="space-y-4">
                  <div className="flex gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setIntlSignInIdentifier('email')}
                      className={`px-3 min-h-[36px] rounded-md border font-semibold cursor-pointer ${
                        intlSignInIdentifier === 'email'
                          ? 'bg-light-primary-container border-light-secondary text-light-primary'
                          : 'border-light-outline-variant text-light-on-surface-variant'
                      }`}
                    >
                      Email Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => setIntlSignInIdentifier('mobile')}
                      className={`px-3 min-h-[36px] rounded-md border font-semibold cursor-pointer ${
                        intlSignInIdentifier === 'mobile'
                          ? 'bg-light-primary-container border-light-secondary text-light-primary'
                          : 'border-light-outline-variant text-light-on-surface-variant'
                      }`}
                    >
                      Country Code + Mobile
                    </button>
                  </div>

                  <form onSubmit={handleIntlSignIn} className="space-y-3">
                    {intlSignInIdentifier === 'email' ? (
                      <div>
                        <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                          Email / Gmail Address
                        </label>
                        <input
                          type="email"
                          value={intlEmail}
                          onChange={(e) => setIntlEmail(e.target.value)}
                          placeholder="scholar@example.com"
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                    ) : (
                      <div>
                        <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                          International Mobile
                        </label>
                        <div className="flex gap-2">
                          <select
                            value={intlCountryCode}
                            onChange={(e) => setIntlCountryCode(e.target.value)}
                            className="min-h-[44px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono text-xs font-bold"
                          >
                            {INTL_COUNTRIES.map((c) => (
                              <option key={c.name} value={c.code}>
                                {c.code} ({c.name.split(' ')[0]})
                              </option>
                            ))}
                          </select>
                          <input
                            type="tel"
                            value={intlPhone}
                            onChange={(e) => setIntlPhone(e.target.value.replace(/\D/g, ''))}
                            placeholder="Mobile digits"
                            className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block font-label text-xs font-semibold text-light-primary">Password</label>
                        <button
                          type="button"
                          onClick={() => {
                            setStudentMode('forgot');
                            if (intlEmail.includes('@')) setForgotEmail(intlEmail.trim());
                            clearFeedback();
                          }}
                          className="text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                        >
                          Forgot Password?
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          type={showIntlPassword ? 'text' : 'password'}
                          value={intlPassword}
                          onChange={(e) => setIntlPassword(e.target.value)}
                          placeholder="Enter password"
                          className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowIntlPassword((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                          aria-label="Toggle password visibility"
                        >
                          <span className="material-symbols-outlined text-lg">
                            {showIntlPassword ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs cursor-pointer text-light-on-surface-variant">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                      />
                      <span>Remember me (stay signed in)</span>
                    </label>

                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-sm font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                    >
                      {busy ? 'Signing In...' : 'Sign In to Global Portal'}
                    </button>
                  </form>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGoogleLogin('igcse')}
                    className="w-full min-h-[44px] px-4 rounded-lg bg-light-primary-container/50 text-light-primary font-label text-xs font-semibold hover:bg-light-primary-container transition-colors flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-base">language</span>
                    <span>Continue with Google (Dubai, London, Singapore IGCSE / A-Level)</span>
                  </button>
                </div>
              )}

              {/* INTERNATIONAL STUDENT: REGISTER */}
              {studentTrack === 'international' && studentMode === 'register' && (
                <form onSubmit={handleIntlRegister} className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-light-surface-container">
                    <button
                      type="button"
                      onClick={() => setIntlMethod('email')}
                      className={`min-h-[36px] rounded-md font-label font-semibold cursor-pointer ${
                        intlMethod === 'email'
                          ? 'bg-light-primary text-light-on-primary'
                          : 'text-light-on-surface-variant'
                      }`}
                    >
                      Option A: Email / Gmail
                    </button>
                    <button
                      type="button"
                      onClick={() => setIntlMethod('international_mobile')}
                      className={`min-h-[36px] rounded-md font-label font-semibold cursor-pointer ${
                        intlMethod === 'international_mobile'
                          ? 'bg-light-primary text-light-on-primary'
                          : 'text-light-on-surface-variant'
                      }`}
                    >
                      Option B: Mobile + Password
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">Full Name *</label>
                      <input
                        type="text"
                        required
                        value={intlFullName}
                        onChange={(e) => setIntlFullName(e.target.value)}
                        placeholder="e.g., Zara Al-Mansoor"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                    </div>
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">Country *</label>
                      <select
                        value={intlCountry}
                        onChange={(e) => {
                          const found = INTL_COUNTRIES.find((c) => c.name === e.target.value);
                          setIntlCountry(e.target.value);
                          if (found) setIntlCountryCode(found.code);
                        }}
                        className="w-full min-h-[44px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-medium"
                      >
                        {INTL_COUNTRIES.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.code})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      {intlMethod === 'email' ? 'Gmail / Email Address *' : 'Email Address (for password recovery)'}
                    </label>
                    <input
                      type="email"
                      required={intlMethod === 'email'}
                      value={intlEmail}
                      onChange={(e) => setIntlEmail(e.target.value)}
                      placeholder="scholar@example.com"
                      className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                    />
                  </div>

                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      Mobile / WhatsApp Number ({intlCountryCode}) *{' '}
                      <span className="font-normal text-light-on-surface-variant">(Institute contact only — no SMS OTP)</span>
                    </label>
                    <div className="flex gap-2">
                      <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono font-bold">
                        {intlCountryCode}
                      </span>
                      <input
                        type="tel"
                        required
                        value={intlPhone}
                        onChange={(e) => setIntlPhone(e.target.value.replace(/\D/g, ''))}
                        placeholder="Mobile / WhatsApp digits"
                        className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">Course / Grade</label>
                      <select
                        value={intlClass}
                        onChange={(e) => setIntlClass(e.target.value)}
                        className="w-full min-h-[44px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                      >
                        <option>IGCSE Grade 9</option>
                        <option>IGCSE Grade 10</option>
                        <option>Cambridge A-Level</option>
                        <option>CBSE Global (UAE / Gulf)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">Learning Mode</label>
                      <select
                        value={intlLearningMode}
                        onChange={(e) => setIntlLearningMode(e.target.value)}
                        className="w-full min-h-[44px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                      >
                        <option>Live Interactive Online</option>
                        <option>1-on-1 Global Mentorship</option>
                        <option>Recorded + Weekly Doubt Live</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">Subjects</label>
                    <input
                      type="text"
                      value={intlSubject}
                      onChange={(e) => setIntlSubject(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">Password</label>
                      <div className="relative">
                        <input
                          type={showIntlPassword ? 'text' : 'password'}
                          required
                          value={intlPassword}
                          onChange={(e) => setIntlPassword(e.target.value)}
                          placeholder="8+ strong password"
                          className="w-full min-h-[44px] px-3 pr-10 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowIntlPassword((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-light-outline cursor-pointer"
                          aria-label="Toggle password visibility"
                        >
                          <span className="material-symbols-outlined text-base">
                            {showIntlPassword ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">
                        Confirm Password
                      </label>
                      <input
                        type="password"
                        required
                        value={intlConfirmPassword}
                        onChange={(e) => setIntlConfirmPassword(e.target.value)}
                        placeholder="Confirm password"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-light-on-surface-variant">
                    Strength: <strong>{intlPwStrength.label}</strong> • Assigned default branch: Online Global
                  </p>

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                  >
                    {busy ? 'Creating International Account...' : 'Create International Student Account'}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ================================================================
              TEACHER TAB
              ================================================================ */}
          {roleTab === 'teacher' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {(
                  [
                    { id: 'signin', label: 'Faculty Sign In' },
                    { id: 'forgot', label: 'Forgot Password' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setTeacherMode(m.id);
                      setShowAdminAssistedFallback(false);
                      clearFeedback();
                    }}
                    className={`px-3 min-h-[34px] rounded-full font-label font-semibold cursor-pointer ${
                      teacherMode === m.id
                        ? 'bg-light-primary text-light-on-primary'
                        : 'bg-light-surface-container text-light-on-surface-variant'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {teacherMode === 'signin' && (
                <>
                  <form onSubmit={handleTeacherPasswordLogin} className="space-y-3">
                    <div>
                      <label className="block font-label text-xs font-semibold text-light-primary mb-1">
                        Registered Mobile Number or Faculty Email
                      </label>
                      <div className="flex gap-2">
                        <select
                          value={teacherCountryCode}
                          onChange={(e) => setTeacherCountryCode(e.target.value)}
                          className="min-h-[44px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono text-xs font-bold"
                          aria-label="Country code for mobile login"
                        >
                          <option value="+91">+91</option>
                          {INTL_COUNTRIES.map((c) => (
                            <option key={c.name} value={c.code}>
                              {c.code}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          autoComplete="username"
                          value={teacherIdentifier}
                          onChange={(e) => setTeacherIdentifier(e.target.value)}
                          placeholder="faculty@gmail.com or verified mobile"
                          className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <p className="text-[11px] text-light-on-surface-variant mt-1">
                        Mobile sign-in requires a verified mobile number; registered email works anytime.
                      </p>
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block font-label text-xs font-semibold text-light-primary">Password</label>
                        <button
                          type="button"
                          onClick={() => {
                            setTeacherMode('forgot');
                            if (teacherIdentifier.includes('@')) setForgotEmail(teacherIdentifier.trim());
                            clearFeedback();
                          }}
                          className="text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                        >
                          Forgot Password?
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          type={showTeacherPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          value={teacherPassword}
                          onChange={(e) => setTeacherPassword(e.target.value)}
                          placeholder="Enter faculty password"
                          className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowTeacherPassword((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                          aria-label="Toggle password visibility"
                        >
                          <span className="material-symbols-outlined text-lg">
                            {showTeacherPassword ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs cursor-pointer text-light-on-surface-variant">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                      />
                      <span>Remember me (stay signed in)</span>
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                    >
                      {busy ? 'Authenticating Faculty...' : 'Sign In as Faculty'}
                    </button>
                  </form>

                  <div className="relative flex items-center py-0.5">
                    <div className="flex-grow border-t border-light-outline-variant/60" />
                    <span className="px-3 text-[11px] font-label text-light-outline uppercase">Or Google</span>
                    <div className="flex-grow border-t border-light-outline-variant/60" />
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGoogleLogin('cbse')}
                    className="w-full min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container transition-colors flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-lg">verified_user</span>
                    <span>{busy ? 'Authenticating...' : 'Continue with Google (Teacher)'}</span>
                  </button>
                </>
              )}

              {teacherMode === 'forgot' && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-1">
                    <p className="font-semibold text-light-primary">Reset Faculty Password</p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      Enter your registered faculty email address to receive a Firebase password reset link.
                    </p>
                  </div>

                  {forgotSuccessMessage ? (
                    <div className="rounded-lg bg-success-container/50 border border-success/30 p-3 text-on-success-container space-y-2">
                      <p className="font-medium">{forgotSuccessMessage}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setTeacherMode('signin');
                          clearFeedback();
                        }}
                        className="font-label font-semibold text-light-primary underline cursor-pointer"
                      >
                        ← Back to Faculty Sign In
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleFirebaseForgotSubmit} className="space-y-3">
                      <input
                        type="email"
                        required
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        placeholder="Registered faculty email address"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Sending Reset Link...' : 'Send Password Reset Link →'}
                      </button>
                    </form>
                  )}

                  <div className="pt-2 border-t border-light-outline-variant/50 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAdminAssistedFallback((v) => !v)}
                      className="text-[11px] text-light-on-surface-variant underline cursor-pointer"
                    >
                      {showAdminAssistedFallback ? 'Hide Admin Fallback' : 'Request Admin-Assisted Recovery'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowTokenCompletePanel(true)}
                      className="text-[11px] text-light-secondary font-semibold hover:underline cursor-pointer"
                    >
                      Have Approval Token? →
                    </button>
                  </div>

                  {showAdminAssistedFallback && (
                    <form onSubmit={handleSubmitRecoveryRequest} className="space-y-2.5 pt-1">
                      {recoverySubmittedMsg && (
                        <div className="rounded-lg bg-success-container/50 border border-success/30 p-2.5 text-on-success-container font-medium">
                          {recoverySubmittedMsg}
                        </div>
                      )}
                      <input
                        type="text"
                        value={recoveryIdentifier}
                        onChange={(e) => setRecoveryIdentifier(e.target.value)}
                        placeholder="Registered faculty email or mobile"
                        className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                      />
                      <input
                        type="text"
                        value={recoveryNote}
                        onChange={(e) => setRecoveryNote(e.target.value)}
                        placeholder="Optional note (e.g., Campus branch & subject)"
                        className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[40px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Sending Request...' : 'Request Admin Recovery Approval'}
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ================================================================
              ADMIN TAB
              ================================================================ */}
          {roleTab === 'admin' && (
            <div className="space-y-4">
              <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 text-xs flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-light-primary">
                    {adminStatus.initialized ? 'Super Admin & Staff Login' : 'Initial Super Admin Setup Required'}
                  </p>
                  <p className="text-[11px] text-light-on-surface-variant">
                    Authorized ID: <span className="font-mono font-bold">{adminStatus.maskedMobile}</span>
                  </p>
                </div>
                {adminStatus.initialized && (
                  <button
                    type="button"
                    onClick={() => {
                      setAdminMode((m) => (m === 'signin' ? 'forgot' : 'signin'));
                      clearFeedback();
                    }}
                    className="text-[11px] font-label font-semibold text-light-secondary hover:underline shrink-0 cursor-pointer"
                  >
                    {adminMode === 'signin' ? 'Forgot Password / Recovery' : 'Back to Sign In'}
                  </button>
                )}
              </div>

              {!adminStatus.initialized ? (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-light-surface-container-low p-1 border border-light-outline-variant/60">
                    <button
                      type="button"
                      onClick={() => {
                        setAdminSetupMethod('email_otp');
                        clearFeedback();
                      }}
                      className={`min-h-[36px] px-2 rounded-md font-label text-[11px] font-bold transition cursor-pointer ${
                        adminSetupMethod === 'email_otp'
                          ? 'bg-light-primary text-light-on-primary shadow-sm'
                          : 'text-light-on-surface-variant hover:text-light-primary'
                      }`}
                    >
                      Gmail OTP Setup
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAdminSetupMethod('alternative');
                        clearFeedback();
                      }}
                      className={`min-h-[36px] px-2 rounded-md font-label text-[11px] font-bold transition cursor-pointer ${
                        adminSetupMethod === 'alternative'
                          ? 'bg-light-primary text-light-on-primary shadow-sm'
                          : 'text-light-on-surface-variant hover:text-light-primary'
                      }`}
                    >
                      Google / Bootstrap Key
                    </button>
                  </div>

                  {adminSetupMethod === 'email_otp' ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-3 gap-1.5 text-[10px] font-label font-semibold">
                        {[
                          { id: 'email', label: '1. Gmail' },
                          { id: 'otp', label: '2. Verify OTP' },
                          { id: 'password', label: '3. Password' },
                        ].map((s) => {
                          const isActive = adminSetupStep === s.id;
                          const isDone =
                            (s.id === 'email' && (adminSetupStep === 'otp' || adminSetupStep === 'password')) ||
                            (s.id === 'otp' && adminSetupStep === 'password');
                          return (
                            <div
                              key={s.id}
                              className={`py-1.5 px-2 rounded-md text-center border ${
                                isActive
                                  ? 'bg-light-primary/10 border-light-primary text-light-primary'
                                  : isDone
                                  ? 'bg-success-container/50 border-success/40 text-on-success-container'
                                  : 'bg-light-surface-container-low border-light-outline-variant/50 text-light-outline'
                              }`}
                            >
                              {isDone ? `✓ ${s.label}` : s.label}
                            </div>
                          );
                        })}
                      </div>

                      {adminStatus.methods && !adminStatus.methods.emailOtp && (
                        <div className="rounded-lg bg-warning-container/50 border border-warning/40 p-3 space-y-1">
                          <p className="font-semibold text-light-primary">Email OTP service not configured yet</p>
                          <p className="text-[11px] text-light-on-surface-variant">
                            Configure <code className="font-mono">RESEND_API_KEY</code> and{' '}
                            <code className="font-mono">NOTIFY_FROM_EMAIL</code> on the server to receive Gmail OTPs, or
                            switch to the <strong>Google / Bootstrap Key</strong> tab.
                          </p>
                        </div>
                      )}

                      {adminSetupStep === 'email' && (
                        <form onSubmit={handleAdminSendSetupOtp} className="space-y-3">
                          <div>
                            <label className="block font-label font-semibold text-light-primary mb-1">
                              Authorized Super Admin Gmail
                            </label>
                            <input
                              type="email"
                              required
                              autoComplete="email"
                              value={adminSetupEmail}
                              onChange={(e) => setAdminSetupEmail(e.target.value)}
                              placeholder="educationrevolution90@gmail.com"
                              className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-sm"
                            />
                            <p className="text-[11px] text-light-on-surface-variant mt-1">
                              We will send a single-use 6-digit OTP to verify institute ownership ({adminStatus.maskedAdminEmail || 'ed***@gmail.com'}).
                            </p>
                          </div>
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                          >
                            {busy ? 'Sending 6-Digit OTP...' : 'Send 6-Digit OTP to Gmail'}
                          </button>
                        </form>
                      )}

                      {adminSetupStep === 'otp' && (
                        <form onSubmit={handleAdminVerifySetupOtp} className="space-y-3">
                          <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-light-primary truncate">
                                OTP sent to {adminSetupMaskedEmail || adminStatus.maskedAdminEmail || 'authorized Gmail'}
                              </p>
                              <p className="text-[11px] text-light-on-surface-variant">
                                Check inbox or spam. Code expires in 5 minutes (max 5 attempts).
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setAdminSetupStep('email');
                                setAdminSetupOtp('');
                                clearFeedback();
                              }}
                              className="text-[11px] font-label font-semibold text-light-secondary hover:underline shrink-0 cursor-pointer"
                            >
                              Change Email
                            </button>
                          </div>
                          <div>
                            <label className="block font-label font-semibold text-light-primary mb-1">
                              Enter 6-Digit OTP Code
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              maxLength={6}
                              required
                              value={adminSetupOtp}
                              onChange={(e) => setAdminSetupOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="000000"
                              className="w-full min-h-[48px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-lg tracking-[0.4em] text-center font-bold"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={busy || adminSetupOtp.length !== 6}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                          >
                            {busy ? 'Verifying OTP...' : 'Verify OTP & Unlock Password Setup'}
                          </button>
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-light-on-surface-variant">Didn&apos;t receive the code?</span>
                            <button
                              type="button"
                              disabled={busy || adminSetupCooldown > 0}
                              onClick={() => void handleAdminSendSetupOtp()}
                              className="font-label font-semibold text-light-secondary hover:underline disabled:text-light-outline disabled:no-underline cursor-pointer"
                            >
                              {adminSetupCooldown > 0 ? `Resend OTP in ${adminSetupCooldown}s` : 'Resend OTP'}
                            </button>
                          </div>
                        </form>
                      )}

                      {adminSetupStep === 'password' && (
                        <form onSubmit={handleAdminSetupSubmit} className="space-y-3">
                          <div className="rounded-lg bg-success-container/50 border border-success/40 p-3 flex items-center justify-between gap-2 text-on-success-container">
                            <span className="font-semibold">
                              ✓ Gmail verified ({adminSetupMaskedEmail || adminStatus.maskedAdminEmail}). Set permanent password.
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setAdminSetupStep('email');
                                setAdminSetupToken('');
                                setAdminSetupChallengeId('');
                                setAdminSetupOtp('');
                                clearFeedback();
                              }}
                              className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
                            >
                              Restart
                            </button>
                          </div>
                          <div>
                            <label className="block font-label font-semibold text-light-primary mb-1">
                              Owner Full Name
                            </label>
                            <input
                              type="text"
                              value={adminFullName}
                              onChange={(e) => setAdminFullName(e.target.value)}
                              className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                            />
                          </div>
                          <div>
                            <label className="block font-label font-semibold text-light-primary mb-1">
                              Authorized Mobile Confirmation (+91, optional)
                            </label>
                            <div className="flex gap-2">
                              <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono font-bold">
                                +91
                              </span>
                              <input
                                type="tel"
                                value={adminPhone}
                                onChange={(e) => setAdminPhone(e.target.value.replace(/\D/g, ''))}
                                placeholder="7319785754"
                                className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-sm"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block font-label font-semibold text-light-primary mb-1">
                              Create Permanent Super Admin Password
                            </label>
                            <div className="relative">
                              <input
                                type={showAdminPassword ? 'text' : 'password'}
                                required
                                autoComplete="new-password"
                                value={adminPassword}
                                onChange={(e) => setAdminPassword(e.target.value)}
                                placeholder="8+ chars (upper, lower, digit & symbol)"
                                className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                              />
                              <button
                                type="button"
                                onClick={() => setShowAdminPassword((v) => !v)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                                aria-label="Toggle password visibility"
                              >
                                <span className="material-symbols-outlined text-lg">
                                  {showAdminPassword ? 'visibility_off' : 'visibility'}
                                </span>
                              </button>
                            </div>
                            <p className="text-[11px] text-light-on-surface-variant mt-1">
                              Strength: <strong>{adminPwStrength.label}</strong>
                            </p>
                          </div>
                          <div>
                            <label className="block font-label font-semibold text-light-primary mb-1">
                              Confirm Permanent Password
                            </label>
                            <div className="relative">
                              <input
                                type={showAdminConfirmPassword ? 'text' : 'password'}
                                required
                                autoComplete="new-password"
                                value={adminConfirmPassword}
                                onChange={(e) => setAdminConfirmPassword(e.target.value)}
                                placeholder="Re-enter permanent password"
                                className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                              />
                              <button
                                type="button"
                                onClick={() => setShowAdminConfirmPassword((v) => !v)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                                aria-label="Toggle confirm password visibility"
                              >
                                <span className="material-symbols-outlined text-lg">
                                  {showAdminConfirmPassword ? 'visibility_off' : 'visibility'}
                                </span>
                              </button>
                            </div>
                          </div>
                          <label className="flex items-center gap-2 text-[11px] text-light-on-surface-variant cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={rememberMe}
                              onChange={(e) => setRememberMe(e.target.checked)}
                              className="h-4 w-4 rounded border-light-outline-variant accent-light-primary"
                            />
                            <span>Remember me on this device (7 days)</span>
                          </label>
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                          >
                            {busy ? 'Activating Super Admin Account...' : 'Activate Super Admin Account'}
                          </button>
                        </form>
                      )}
                    </div>
                  ) : (
                    <form onSubmit={handleAdminSetupSubmit} className="space-y-3 text-xs">
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Authorized Super Admin Mobile (+91)
                        </label>
                        <div className="flex gap-2">
                          <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono font-bold">
                            +91
                          </span>
                          <input
                            type="tel"
                            value={adminPhone}
                            onChange={(e) => setAdminPhone(e.target.value.replace(/\D/g, ''))}
                            className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-sm"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Administrator Display Name
                        </label>
                        <input
                          type="text"
                          value={adminFullName}
                          onChange={(e) => setAdminFullName(e.target.value)}
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Create Super Admin Password (8+ chars, upper, lower, digit &amp; symbol)
                        </label>
                        <div className="relative">
                          <input
                            type={showAdminPassword ? 'text' : 'password'}
                            value={adminPassword}
                            onChange={(e) => setAdminPassword(e.target.value)}
                            placeholder="8+ chars (upper, lower, digit & symbol)"
                            className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowAdminPassword((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                            aria-label="Toggle password visibility"
                          >
                            <span className="material-symbols-outlined text-lg">
                              {showAdminPassword ? 'visibility_off' : 'visibility'}
                            </span>
                          </button>
                        </div>
                        <p className="text-[11px] text-light-on-surface-variant mt-1">
                          Strength: <strong>{adminPwStrength.label}</strong>
                        </p>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">Confirm Password</label>
                        <input
                          type="password"
                          value={adminConfirmPassword}
                          onChange={(e) => setAdminConfirmPassword(e.target.value)}
                          placeholder="Confirm password"
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>

                      <div className="rounded-xl bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-2">
                        <span className="font-semibold text-light-primary block">
                          Server Ownership Verification ({adminStatus.maskedAdminEmail || 'ed***@gmail.com'})
                        </span>
                        <p className="text-[11px] text-light-on-surface-variant">
                          Sign in via Google ({adminStatus.maskedAdminEmail || 'educationrevolution90@gmail.com'}) below OR
                          enter your server <code className="font-mono">ADMIN_BOOTSTRAP_KEY</code>:
                        </p>
                        <input
                          type="password"
                          value={adminBootstrapKey}
                          onChange={(e) => setAdminBootstrapKey(e.target.value)}
                          placeholder="Enter server ADMIN_BOOTSTRAP_KEY (optional if Google signed in)"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
                        />
                      </div>

                      <label className="flex items-center gap-2 text-[11px] text-light-on-surface-variant cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          className="h-4 w-4 rounded border-light-outline-variant accent-light-primary"
                        />
                        <span>Remember me on this device (7 days)</span>
                      </label>

                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Creating Secure Hash...' : 'Verify & Initialize Super Admin Account'}
                      </button>
                    </form>
                  )}
                </div>
              ) : adminMode === 'signin' ? (
                <form onSubmit={handleAdminMobileLogin} className="space-y-3 text-xs">
                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      Admin Email or Verified Mobile (+91)
                    </label>
                    <div className="flex gap-2">
                      <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono font-bold">
                        ID / +91
                      </span>
                      <input
                        type="text"
                        autoComplete="username"
                        value={adminLoginIdentifier}
                        onChange={(e) => setAdminLoginIdentifier(e.target.value)}
                        placeholder="educationrevolution90@gmail.com or verified mobile"
                        className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-sm"
                      />
                    </div>
                    <p className="text-[11px] text-light-on-surface-variant mt-1">
                      Mobile sign-in requires a verified mobile number; use your authorized Gmail anytime.
                    </p>
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block font-label font-semibold text-light-primary">
                        Administrator Password
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setAdminMode('forgot');
                          if (adminLoginIdentifier.includes('@')) setForgotEmail(adminLoginIdentifier.trim());
                          clearFeedback();
                        }}
                        className="text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                      >
                        Forgot Password?
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        type={showAdminPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        placeholder="Enter administrator password"
                        className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAdminPassword((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                        aria-label="Toggle password visibility"
                      >
                        <span className="material-symbols-outlined text-lg">
                          {showAdminPassword ? 'visibility_off' : 'visibility'}
                        </span>
                      </button>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-light-on-surface-variant">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                    />
                    <span>Remember me (stay signed in)</span>
                  </label>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                  >
                    {busy ? 'Verifying Admin Session...' : 'Sign In as Administrator'}
                  </button>
                </form>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-light-surface-container">
                    <button
                      type="button"
                      onClick={() => {
                        setAdminRecoveryMethod('firebase_email');
                        clearFeedback();
                      }}
                      className={`min-h-[36px] rounded-md font-label font-semibold cursor-pointer ${
                        adminRecoveryMethod === 'firebase_email'
                          ? 'bg-light-primary text-light-on-primary'
                          : 'text-light-on-surface-variant'
                      }`}
                    >
                      Email Reset Link
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAdminRecoveryMethod('emergency_key');
                        clearFeedback();
                      }}
                      className={`min-h-[36px] rounded-md font-label font-semibold cursor-pointer ${
                        adminRecoveryMethod === 'emergency_key'
                          ? 'bg-light-primary text-light-on-primary'
                          : 'text-light-on-surface-variant'
                      }`}
                    >
                      Emergency Bootstrap Key
                    </button>
                  </div>

                  {adminRecoveryMethod === 'firebase_email' ? (
                    <div className="space-y-3">
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-1">
                        <p className="font-title font-bold text-light-primary">
                          Reset Administrator Password (Email Link)
                        </p>
                        <p className="text-[11px] text-light-on-surface-variant">
                          Enter your registered administrator email address to receive a Firebase password reset link.
                        </p>
                      </div>

                      {forgotSuccessMessage ? (
                        <div className="rounded-lg bg-success-container/50 border border-success/30 p-3 text-on-success-container space-y-2">
                          <p className="font-medium">{forgotSuccessMessage}</p>
                          <button
                            type="button"
                            onClick={() => {
                              setAdminMode('signin');
                              clearFeedback();
                            }}
                            className="font-label font-semibold text-light-primary underline cursor-pointer"
                          >
                            ← Back to Admin Sign In
                          </button>
                        </div>
                      ) : (
                        <form onSubmit={handleFirebaseForgotSubmit} className="space-y-3">
                          <input
                            type="email"
                            required
                            value={forgotEmail}
                            onChange={(e) => setForgotEmail(e.target.value)}
                            placeholder="educationrevolution90@gmail.com"
                            className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                          />
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                          >
                            {busy ? 'Sending Reset Link...' : 'Send Password Reset Link →'}
                          </button>
                        </form>
                      )}
                    </div>
                  ) : (
                    <form onSubmit={handleAdminEmergencyRecover} className="space-y-3">
                      <div className="rounded-lg bg-warning-container/50 border border-warning/40 p-3 space-y-1">
                        <p className="font-title font-bold text-light-primary">
                          Emergency Super Admin Recovery (Server Bootstrap Key)
                        </p>
                        <p className="text-[11px] text-light-on-surface-variant">
                          Verify with your registered Super Admin identity and server{' '}
                          <code className="font-mono">ADMIN_BOOTSTRAP_KEY</code>. Resets password, clears lockouts, and
                          revokes all prior sessions.
                        </p>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Super Admin Email or Mobile
                        </label>
                        <input
                          type="text"
                          value={emergencyIdentifier}
                          onChange={(e) => setEmergencyIdentifier(e.target.value)}
                          placeholder="educationrevolution90@gmail.com or 7319785754"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Server ADMIN_BOOTSTRAP_KEY *
                        </label>
                        <input
                          type="password"
                          required
                          value={emergencyBootstrapKey}
                          onChange={(e) => setEmergencyBootstrapKey(e.target.value)}
                          placeholder="Enter server bootstrap key"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          New Super Admin Password (8+ chars, upper, lower, digit &amp; symbol)
                        </label>
                        <div className="relative">
                          <input
                            type={showEmergencyPassword ? 'text' : 'password'}
                            required
                            value={emergencyNewPassword}
                            onChange={(e) => setEmergencyNewPassword(e.target.value)}
                            placeholder="Enter strong new password"
                            className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowEmergencyPassword((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                            aria-label="Toggle password visibility"
                          >
                            <span className="material-symbols-outlined text-lg">
                              {showEmergencyPassword ? 'visibility_off' : 'visibility'}
                            </span>
                          </button>
                        </div>
                        <p className="text-[11px] text-light-on-surface-variant mt-1">
                          Strength: <strong>{emergencyPwStrength.label}</strong>
                        </p>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Confirm New Password
                        </label>
                        <input
                          type="password"
                          required
                          value={emergencyConfirmPassword}
                          onChange={(e) => setEmergencyConfirmPassword(e.target.value)}
                          placeholder="Confirm new password"
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Recovering Super Admin...' : 'Recover Super Admin & Revoke Old Sessions'}
                      </button>
                    </form>
                  )}
                </div>
              )}

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-light-outline-variant/60" />
                <span className="px-3 text-[11px] font-label text-light-outline uppercase">
                  Or Authorized Google Admin
                </span>
                <div className="flex-grow border-t border-light-outline-variant/60" />
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGoogleLogin('cbse')}
                className="w-full min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <span className="material-symbols-outlined text-base">admin_panel_settings</span>
                <span>Continue with Google (educationrevolution90@gmail.com)</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
