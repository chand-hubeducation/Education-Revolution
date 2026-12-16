import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import {
  canAccessRoute,
  formatAuthError,
  getDefaultRouteForUser,
  loginWithGoogle,
} from '../services/authService';
import { auth } from '../services/firebase';
import {
  completeAccountActivation,
  completePasswordResetApi,
  emergencyRecoverAdminApi,
  fetchAdminStatus,
  loginAdminWithMobile,
  loginIndianStudent,
  loginInternationalStudent,
  loginTeacherWithPassword,
  registerInternationalStudent,
  requestAccountActivationOtp,
  requestAdminSetupOtp,
  requestForgotPasswordOtp,
  requestPasswordResetApi,
  resetPasswordWithEmailOtp,
  setupSuperAdmin,
  verifyAccountActivationOtp,
  verifyForgotPasswordOtp,
} from '../services/apiService';
import { parseRouteFromUrl } from '../utils/routing';
import { CurriculumType } from '../types';

type RoleTab = 'student' | 'teacher' | 'admin';
type StudentTrack = 'indian' | 'international';
type StudentMode = 'signin' | 'activate' | 'register' | 'forgot';
type IntlMethod = 'email' | 'international_mobile';

const ROLE_INFO: Record<RoleTab, { label: string; hint: string }> = {
  student: {
    label: 'Student',
    hint: 'Mobile, Email, or Student ID + Password • First-Time Activation & Recovery',
  },
  teacher: {
    label: 'Teacher',
    hint: 'Authorized Faculty — Mobile / Email + Password Sign In & Gmail OTP Activation',
  },
  admin: {
    label: 'Admin',
    hint: 'Multi-Branch ERP — Super Admin (+91 ******5754) & Branch Managers',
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

function extractResetTokenFromLocation(): string {
  if (typeof window === 'undefined') return '';
  return parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search).resetToken || '';
}

function extractInitialRoleTab(): RoleTab {
  if (typeof window === 'undefined') return 'student';
  const parsed = parseRouteFromUrl(window.location.pathname, window.location.hash, window.location.search);
  return parsed.loginPortalHint || 'student';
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
  } = useApp();

  const [roleTab, setRoleTab] = useState<RoleTab>(extractInitialRoleTab);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [pendingActivationPrompt, setPendingActivationPrompt] = useState<boolean>(false);
  const [rememberMe, setRememberMe] = useState<boolean>(true);

  // Student track & mode
  const [studentTrack, setStudentTrack] = useState<StudentTrack>('indian');
  const [studentMode, setStudentMode] = useState<StudentMode>(() =>
    loginInitialMode === 'register' ? 'activate' : 'signin'
  );

  useEffect(() => {
    setStudentMode((prev) => {
      if (loginInitialMode === 'register') {
        return studentTrack === 'international' ? 'register' : 'activate';
      }
      return prev === 'register' || prev === 'activate' ? 'signin' : loginInitialMode || 'signin';
    });
  }, [loginInitialMode, studentTrack]);

  // Indian Student Sign-In State (Mobile + Password ONLY, no OTP on normal login)
  const [stuPhone, setStuPhone] = useState('');
  const [stuPassword, setStuPassword] = useState('');
  const [showStuPassword, setShowStuPassword] = useState(false);

  // First-Time Account Activation via Resend Gmail OTP (Students, Teachers, Staff)
  const [activateStep, setActivateStep] = useState<1 | 2 | 3>(1);
  const [activateCountryCode, setActivateCountryCode] = useState('+91');
  const [activatePhone, setActivatePhone] = useState('');
  const [activateEmailConfirm, setActivateEmailConfirm] = useState('');
  const [activateChallengeId, setActivateChallengeId] = useState('');
  const [activateMaskedEmail, setActivateMaskedEmail] = useState<string | undefined>(undefined);
  const [activateOtp, setActivateOtp] = useState('');
  const [activateCooldown, setActivateCooldown] = useState(0);
  const [activateVerificationToken, setActivateVerificationToken] = useState('');
  const [activatePassword, setActivatePassword] = useState('');
  const [activateConfirmPassword, setActivateConfirmPassword] = useState('');
  const [showActivatePassword, setShowActivatePassword] = useState(false);

  // Forgot Password via Resend Gmail OTP (Admin, Teacher, Student)
  const [forgotStep, setForgotStep] = useState<1 | 2 | 3>(1);
  const [forgotCountryCode, setForgotCountryCode] = useState('+91');
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotChallengeId, setForgotChallengeId] = useState('');
  const [forgotMaskedEmail, setForgotMaskedEmail] = useState<string | undefined>(undefined);
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotCooldown, setForgotCooldown] = useState(0);
  const [forgotResetToken, setForgotResetToken] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  // Optional Admin-Assisted Fallback Recovery & One-Time Token Completion State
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

  // Teacher Login & Activation/Recovery State
  const [teacherMode, setTeacherMode] = useState<'signin' | 'activate' | 'forgot'>('signin');
  const [teacherIdentifier, setTeacherIdentifier] = useState('');
  const [teacherCountryCode, setTeacherCountryCode] = useState('+91');
  const [teacherPassword, setTeacherPassword] = useState('');
  const [showTeacherPassword, setShowTeacherPassword] = useState(false);

  // Admin Super Admin (+91 7319785754) State
  const [adminStatus, setAdminStatus] = useState<{
    loaded: boolean;
    initialized: boolean;
    maskedMobile: string;
    maskedAdminEmail?: string;
    methods?: { emailOtp: boolean; bootstrapKey: boolean; googleBootstrap: boolean };
  }>({ loaded: false, initialized: true, maskedMobile: '+91 ******5754' });
  const [adminMode, setAdminMode] = useState<'signin' | 'forgot'>('signin');
  const [adminPhone, setAdminPhone] = useState('7319785754');
  const [adminFullName, setAdminFullName] = useState('ERI Super Administrator');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminSetupChallengeId, setAdminSetupChallengeId] = useState('');
  const [adminSetupOtp, setAdminSetupOtp] = useState('');
  const [adminSetupMaskedEmail, setAdminSetupMaskedEmail] = useState('');
  const [adminSetupCooldown, setAdminSetupCooldown] = useState(0);
  const [adminBootstrapKey, setAdminBootstrapKey] = useState('');
  const [adminUseKeyMode, setAdminUseKeyMode] = useState(false);
  const [adminRecoveryMethod, setAdminRecoveryMethod] = useState<'email_otp' | 'emergency_key'>('email_otp');
  const [emergencyIdentifier, setEmergencyIdentifier] = useState('educationrevolution90@gmail.com');
  const [emergencyBootstrapKey, setEmergencyBootstrapKey] = useState('');
  const [emergencyNewPassword, setEmergencyNewPassword] = useState('');
  const [emergencyConfirmPassword, setEmergencyConfirmPassword] = useState('');
  const [showEmergencyPassword, setShowEmergencyPassword] = useState(false);

  useEffect(() => {
    if (activateCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setActivateCooldown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activateCooldown]);

  useEffect(() => {
    if (forgotCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setForgotCooldown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [forgotCooldown]);

  useEffect(() => {
    if (adminSetupCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setAdminSetupCooldown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [adminSetupCooldown]);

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
    setRecoverySubmittedMsg(null);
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
      const profile = await loginWithGoogle({
        curriculum: chosenCurriculum,
        branchId: chosenCurriculum === 'igcse' || chosenCurriculum === 'a_level' ? 'online-global' : 'sobhan',
      });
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
      const code = getApiErrorCode(err);
      const message = err instanceof Error ? err.message : 'Unable to sign in.';
      setAuthError(message);
      if (code === 'ACCOUNT_PENDING_ACTIVATION' || message.toLowerCase().includes('pending first-time activation')) {
        setPendingActivationPrompt(true);
        setActivateCountryCode('+91');
        setActivatePhone(raw);
      }
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // FIRST-TIME ACCOUNT ACTIVATION VIA RESEND GMAIL OTP
  // ============================================================================

  const handleRequestActivationOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const raw = activatePhone.trim();
    if (raw.length < 3) {
      setAuthError('Enter your registered mobile number, email, or Student ID / Roll No.');
      return;
    }
    setBusy(true);
    try {
      const res = await requestAccountActivationOtp({
        countryCode: activateCountryCode,
        identifier: raw,
        email: activateEmailConfirm.trim() || undefined,
      });
      setActivateChallengeId(res.challengeId);
      setActivateMaskedEmail(res.maskedEmail);
      setActivateCooldown(res.cooldownSeconds || 60);
      setActivateStep(2);
      setInfoNotice(
        res.maskedEmail
          ? `6-digit Gmail OTP sent to ${res.maskedEmail}. Expires in 5 minutes.`
          : res.message
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to send activation OTP email.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyActivationOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!/^\d{6}$/.test(activateOtp.trim())) {
      setAuthError('Enter the 6-digit verification code sent to your registered Gmail.');
      return;
    }
    setBusy(true);
    try {
      const res = await verifyAccountActivationOtp({
        challengeId: activateChallengeId,
        countryCode: activateCountryCode,
        identifier: activatePhone.trim(),
        otpCode: activateOtp.trim(),
      });
      setActivateVerificationToken(res.verificationToken);
      setActivateStep(3);
      setInfoNotice(
        res.displayName
          ? `Verified ${res.displayName}. Choose your personal password below.`
          : 'Gmail OTP verified. Create your personal password below.'
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid or expired OTP code.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteActivation = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const strength = evaluatePasswordStrength(activatePassword);
    if (!strength.valid) {
      setAuthError('Password must be 8+ characters with uppercase, lowercase, a number, and a special character.');
      return;
    }
    if (activatePassword !== activateConfirmPassword) {
      setAuthError('Password and Confirm Password do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await completeAccountActivation({
        verificationToken: activateVerificationToken,
        countryCode: activateCountryCode,
        identifier: activatePhone.trim(),
        password: activatePassword,
        confirmPassword: activateConfirmPassword,
        rememberMe,
      });
      setActivatePassword('');
      setActivateConfirmPassword('');
      setActivateOtp('');
      setActivateVerificationToken('');
      setActivateStep(1);
      completeSignIn(res.user, `Account activated! Welcome, ${res.user.displayName}.`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to complete account activation.');
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // FORGOT PASSWORD RECOVERY VIA RESEND GMAIL OTP
  // ============================================================================

  const handleRequestForgotOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const raw = forgotIdentifier.trim();
    if (raw.length < 4) {
      setAuthError('Enter your registered mobile number or email address.');
      return;
    }
    setBusy(true);
    try {
      const res = await requestForgotPasswordOtp({
        countryCode: forgotCountryCode,
        identifier: raw,
      });
      setForgotChallengeId(res.challengeId);
      setForgotMaskedEmail(res.maskedEmail);
      setForgotCooldown(res.cooldownSeconds || 60);
      setForgotStep(2);
      setInfoNotice(
        res.maskedEmail
          ? `6-digit password recovery OTP sent to ${res.maskedEmail}. Expires in 5 minutes.`
          : res.message
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to send recovery OTP.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyForgotOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!/^\d{6}$/.test(forgotOtp.trim())) {
      setAuthError('Enter the 6-digit recovery code sent to your email.');
      return;
    }
    setBusy(true);
    try {
      const res = await verifyForgotPasswordOtp({
        challengeId: forgotChallengeId,
        countryCode: forgotCountryCode,
        identifier: forgotIdentifier.trim(),
        otpCode: forgotOtp.trim(),
      });
      setForgotResetToken(res.resetToken);
      setForgotStep(3);
      setInfoNotice('Email OTP verified. Set your new strong password below.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid or expired recovery OTP.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const strength = evaluatePasswordStrength(forgotNewPassword);
    if (!strength.valid) {
      setAuthError('New password must be 8+ characters with uppercase, lowercase, a number, and a special character.');
      return;
    }
    if (forgotNewPassword !== forgotConfirmPassword) {
      setAuthError('New password and Confirm Password do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await resetPasswordWithEmailOtp({
        resetToken: forgotResetToken,
        countryCode: forgotCountryCode,
        identifier: forgotIdentifier.trim(),
        newPassword: forgotNewPassword,
        confirmPassword: forgotConfirmPassword,
      });
      setForgotNewPassword('');
      setForgotConfirmPassword('');
      setForgotOtp('');
      setForgotResetToken('');
      setForgotStep(1);
      if (roleTab === 'student') setStudentMode('signin');
      if (roleTab === 'teacher') setTeacherMode('signin');
      if (roleTab === 'admin') setAdminMode('signin');
      setInfoNotice(res.message || 'Password updated cleanly. Sign in with your new password.');
      showToast('Password updated! Please sign in with your new password.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to reset password.');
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
      setAuthError(err instanceof Error ? err.message : 'International sign-in failed.');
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
        phoneNumber: intlPhone.trim() ? intlPhone.replace(/\D/g, '') : undefined,
        classId: intlClass,
        subject: intlSubject,
        learningMode: intlLearningMode,
        password: intlPassword,
        confirmPassword: intlConfirmPassword,
      });
      completeSignIn({ ...res.user, authSource: 'eri_session' }, `International account created (${res.studentId}).`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'International registration failed.');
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
    if (!teacherIdentifier.trim() || !teacherPassword) {
      setAuthError('Enter your registered faculty mobile number (or email) and password.');
      return;
    }
    setBusy(true);
    try {
      const res = await loginTeacherWithPassword({
        identifier: teacherIdentifier.trim(),
        countryCode: teacherCountryCode,
        password: teacherPassword,
        rememberMe,
      });
      completeSignIn(res.user, `Signed in as ${res.user.displayName} (Faculty)`);
    } catch (err) {
      const code = getApiErrorCode(err);
      const message = err instanceof Error ? err.message : 'Invalid faculty credentials.';
      setAuthError(message);
      if (code === 'ACCOUNT_PENDING_ACTIVATION' || message.toLowerCase().includes('pending first-time activation')) {
        setPendingActivationPrompt(true);
        const digits = teacherIdentifier.replace(/\D/g, '');
        if (digits.length >= 7 && !teacherIdentifier.includes('@')) {
          setActivateCountryCode(teacherCountryCode);
          setActivatePhone(digits);
        } else if (teacherIdentifier.includes('@')) {
          setActivateEmailConfirm(teacherIdentifier.trim());
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestAdminSetupOtp = async () => {
    clearFeedback();
    const digits = adminPhone.replace(/\D/g, '');
    if (digits.length !== 10) {
      setAuthError('Enter the authorized 10-digit Super Admin mobile number.');
      return;
    }
    setBusy(true);
    try {
      const res = await requestAdminSetupOtp({
        countryCode: '+91',
        phoneNumber: digits,
      });
      setAdminSetupChallengeId(res.challengeId);
      setAdminSetupMaskedEmail(res.maskedEmail);
      setAdminSetupCooldown(res.cooldownSeconds || 60);
      setInfoNotice(`6-digit Super Admin setup OTP sent to ${res.maskedEmail}. Valid for 5 minutes.`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to send Super Admin verification OTP.');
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

    const fbEmail = auth.currentUser?.email?.toLowerCase();
    let firebaseIdToken: string | undefined;
    if (fbEmail === 'educationrevolution90@gmail.com' && auth.currentUser) {
      try {
        firebaseIdToken = await auth.currentUser.getIdToken();
      } catch {
        firebaseIdToken = undefined;
      }
    }

    const hasOtp = Boolean(adminSetupChallengeId.trim() && /^\d{6}$/.test(adminSetupOtp.trim()));
    const hasKey = Boolean(adminBootstrapKey.trim());
    if (!hasOtp && !hasKey && !firebaseIdToken) {
      setAuthError(
        'Verify your identity first: request & enter the 6-digit OTP sent to educationrevolution90@gmail.com, enter a server Bootstrap Key, or sign in via Google (educationrevolution90@gmail.com).'
      );
      return;
    }

    setBusy(true);
    try {
      const res = await setupSuperAdmin({
        countryCode: '+91',
        phoneNumber: adminPhone.replace(/\D/g, ''),
        fullName: adminFullName.trim() || 'ERI Super Administrator',
        password: adminPassword,
        confirmPassword: adminConfirmPassword,
        challengeId: hasOtp ? adminSetupChallengeId.trim() : undefined,
        otpCode: hasOtp ? adminSetupOtp.trim() : undefined,
        bootstrapKey: hasKey ? adminBootstrapKey.trim() : undefined,
        firebaseIdToken,
      });
      setAdminStatus((prev) => ({ ...prev, loaded: true, initialized: true, maskedMobile: '+91 ******5754' }));
      completeSignIn(res.user, 'Super Admin account initialized and signed in.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Super Admin setup failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdminMobileLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const trimmed = adminPhone.trim();
    if (!trimmed || !adminPassword) {
      setAuthError('Enter administrator mobile number or email and password.');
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
      const code = getApiErrorCode(err);
      const message = err instanceof Error ? err.message : 'Invalid administrator credentials.';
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
      setAdminRecoveryMethod('email_otp');
      setInfoNotice(res.message || 'Super Admin password recovered. Sign in with your new password.');
      showToast('Emergency recovery complete! All prior Super Admin sessions revoked.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Emergency Super Admin recovery failed.');
    } finally {
      setBusy(false);
    }
  };

  const activatePwStrength = evaluatePasswordStrength(activatePassword);
  const forgotPwStrength = evaluatePasswordStrength(forgotNewPassword);
  const intlPwStrength = evaluatePasswordStrength(intlPassword);
  const adminPwStrength = evaluatePasswordStrength(adminPassword);
  const emergencyPwStrength = evaluatePasswordStrength(emergencyNewPassword);
  const tokenPwStrength = evaluatePasswordStrength(tokenNewPassword);

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-light-background overflow-x-hidden">

      {/* Left Brand Panel (Preserved verbatim with Human Heart Classroom Photograph) */}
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
              <p className="font-display text-lg leading-tight">Education Revolution Institute</p>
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
              6 Years of Excellence in Smart Education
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
            <h2 className="font-display text-headline-md text-light-primary">Sign In / Activate ERI Portal</h2>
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
                    if (roleTab === 'student') {
                      setStudentTrack('indian');
                      setStudentMode('activate');
                    } else if (roleTab === 'teacher') {
                      setTeacherMode('activate');
                    } else {
                      setRoleTab('teacher');
                      setTeacherMode('activate');
                    }
                    setActivateStep(1);
                  }}
                  className="px-3 min-h-[36px] rounded-md bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
                >
                  Activate Account with Gmail OTP →
                </button>
              )}
            </div>
          )}

          {infoNotice && (
            <div className="rounded-lg bg-light-primary-container/50 border border-light-secondary/30 p-3 text-xs text-light-primary">
              {infoNotice}
            </div>
          )}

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
              STUDENT TAB (MOBILE + PASSWORD SIGN IN & GMAIL OTP ACTIVATION/RECOVERY)
              ================================================================ */}
          {roleTab === 'student' && (
            <div className="space-y-4">
              {/* Indian vs International Track Switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg border border-light-outline-variant/60 bg-light-surface">
                <button
                  type="button"
                  onClick={() => {
                    setStudentTrack('indian');
                    if (studentMode === 'register') setStudentMode('activate');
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
                      { id: 'activate' as StudentMode, label: 'Activate Account (Gmail OTP)' },
                      { id: 'forgot' as StudentMode, label: 'Forgot Password' },
                    ]
                  : [
                      { id: 'signin' as StudentMode, label: 'Sign In' },
                      { id: 'register' as StudentMode, label: 'Global Registration' },
                      { id: 'activate' as StudentMode, label: 'Activate Account' },
                      { id: 'forgot' as StudentMode, label: 'Forgot Password' },
                    ]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setStudentMode(m.id);
                      setActivateStep(1);
                      setForgotStep(1);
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

              {/* INDIAN STUDENT: UNIFIED SIGN IN (MOBILE / EMAIL / STUDENT ID / ROLL NO + PASSWORD) */}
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
                            setForgotStep(1);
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
                        <span>Remember me (7 days)</span>
                      </label>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setShowTokenCompletePanel(true);
                            clearFeedback();
                          }}
                          className="font-semibold text-light-primary hover:underline cursor-pointer"
                        >
                          Use Activation Token
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setStudentMode('activate');
                            setActivateStep(1);
                            if (stuPhone) setActivatePhone(stuPhone);
                            clearFeedback();
                          }}
                          className="font-semibold text-light-secondary hover:underline cursor-pointer"
                        >
                          First-time user? Activate →
                        </button>
                      </div>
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
                    <span className="text-light-on-surface-variant">
                      New to ERI and not enrolled yet?
                    </span>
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
                    className="w-full min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-base">verified_user</span>
                    <span>Continue with Google (CBSE / ICSE Student)</span>
                  </button>
                </div>
              )}

              {/* FIRST-TIME ACCOUNT ACTIVATION VIA RESEND GMAIL OTP (INDIAN & GLOBAL STUDENTS) */}
              {studentMode === 'activate' && (
                <div className="space-y-4">
                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 text-xs space-y-1">
                    <p className="font-semibold text-light-primary">
                      First-Time Account Activation (Gmail OTP Verification)
                    </p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      Pre-registered students verify a 6-digit OTP sent via Gmail/Resend and set their own personal
                      password. Normal daily sign-ins only use your mobile number and password.
                    </p>
                    <button
                      type="button"
                      onClick={() => navigate('home')}
                      className="text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                    >
                      Not enrolled yet? Submit an Admission Enquiry on Homepage →
                    </button>
                  </div>

                  {/* Step Strip */}
                  <div className="grid grid-cols-3 gap-1.5 text-center">
                    {[
                      { step: 1, label: '1. Mobile ID' },
                      { step: 2, label: '2. Gmail OTP' },
                      { step: 3, label: '3. Set Password' },
                    ].map((s) => (
                      <div
                        key={s.step}
                        className={`py-1.5 px-1 rounded-md font-label text-[11px] font-semibold ${
                          activateStep === s.step
                            ? 'bg-light-primary text-light-on-primary'
                            : activateStep > s.step
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-light-surface-container text-light-on-surface-variant'
                        }`}
                      >
                        {s.label}
                      </div>
                    ))}
                  </div>

                  {activateStep === 1 && (
                    <form onSubmit={handleRequestActivationOtp} className="space-y-3 text-xs">
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Registered Mobile, Email, or Student ID / Roll No *
                        </label>
                        <div className="flex gap-2">
                          <select
                            value={activateCountryCode}
                            onChange={(e) => setActivateCountryCode(e.target.value)}
                            className="min-h-[44px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono font-bold text-xs"
                          >
                            <option value="+91">+91 (IN)</option>
                            {INTL_COUNTRIES.map((c) => (
                              <option key={c.name} value={c.code}>
                                {c.code}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            required
                            value={activatePhone}
                            onChange={(e) => setActivatePhone(e.target.value)}
                            placeholder="10-digit mobile, email, or ERI-2026-..."
                            className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Registered Email / Gmail (Optional check)
                        </label>
                        <input
                          type="email"
                          value={activateEmailConfirm}
                          onChange={(e) => setActivateEmailConfirm(e.target.value)}
                          placeholder="student@gmail.com"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Sending Gmail OTP...' : 'Send 6-Digit Gmail OTP →'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowTokenCompletePanel(true);
                          clearFeedback();
                        }}
                        className="w-full text-center text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                      >
                        Have an Admin One-Time Activation Token / Link? Set Password Directly →
                      </button>
                    </form>
                  )}

                  {activateStep === 2 && (
                    <form onSubmit={handleVerifyActivationOtp} className="space-y-3 text-xs">
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-2.5 flex items-center justify-between gap-2">
                        <span>
                          Email OTP sent to{' '}
                          <strong className="font-mono text-light-primary">
                            {activateMaskedEmail || 'registered email'}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setActivateStep(1)}
                          className="text-light-secondary font-semibold hover:underline cursor-pointer"
                        >
                          Change Mobile
                        </button>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Enter 6-Digit Gmail OTP *
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={activateOtp}
                          onChange={(e) => setActivateOtp(e.target.value.replace(/\D/g, ''))}
                          placeholder="6-digit code"
                          className="w-full min-h-[46px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-lg tracking-[0.35em] text-center"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-light-on-surface-variant">
                          Valid for 5 minutes • Max 5 attempts
                        </span>
                        <button
                          type="button"
                          disabled={busy || activateCooldown > 0}
                          onClick={(e) => void handleRequestActivationOtp(e)}
                          className="font-semibold text-light-secondary hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {activateCooldown > 0 ? `Resend OTP in ${activateCooldown}s` : 'Resend OTP'}
                        </button>
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Verifying OTP...' : 'Verify Gmail OTP & Continue →'}
                      </button>
                    </form>
                  )}

                  {activateStep === 3 && (
                    <form onSubmit={handleCompleteActivation} className="space-y-3 text-xs">
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Create Personal Password (8+ chars, upper, lower, digit &amp; symbol)
                        </label>
                        <div className="relative">
                          <input
                            type={showActivatePassword ? 'text' : 'password'}
                            value={activatePassword}
                            onChange={(e) => setActivatePassword(e.target.value)}
                            placeholder="Create strong password"
                            className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowActivatePassword((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-lg">
                              {showActivatePassword ? 'visibility_off' : 'visibility'}
                            </span>
                          </button>
                        </div>
                        <p className="text-[11px] text-light-on-surface-variant mt-1">
                          Strength: <strong>{activatePwStrength.label}</strong>
                        </p>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Confirm Personal Password
                        </label>
                        <input
                          type="password"
                          value={activateConfirmPassword}
                          onChange={(e) => setActivateConfirmPassword(e.target.value)}
                          placeholder="Re-enter password"
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <label className="inline-flex items-center gap-2 cursor-pointer text-light-on-surface-variant">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                        />
                        <span>Remember me (7 days)</span>
                      </label>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Activating Account...' : 'Activate Account & Sign In'}
                      </button>
                    </form>
                  )}
                </div>
              )}

              {/* STUDENT FORGOT PASSWORD VIA RESEND GMAIL OTP (+ ADMIN-ASSISTED FALLBACK) */}
              {studentMode === 'forgot' && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-1">
                    <p className="font-semibold text-light-primary">Forgot Password Recovery (Gmail OTP)</p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      Verify your identity using a 6-digit one-time code delivered to your registered Gmail/email address
                      via Resend. Previous sessions are invalidated immediately after reset.
                    </p>
                  </div>

                  {forgotStep === 1 && (
                    <form onSubmit={handleRequestForgotOtp} className="space-y-3">
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Registered Mobile, Email, or Student ID / Roll No *
                        </label>
                        <div className="flex gap-2">
                          <select
                            value={forgotCountryCode}
                            onChange={(e) => setForgotCountryCode(e.target.value)}
                            className="min-h-[44px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono font-bold text-xs"
                          >
                            <option value="+91">+91 (IN)</option>
                            {INTL_COUNTRIES.map((c) => (
                              <option key={c.name} value={c.code}>
                                {c.code}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={forgotIdentifier}
                            onChange={(e) => setForgotIdentifier(e.target.value)}
                            placeholder="Mobile, email, or ERI-2026-..."
                            className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                        </div>
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Sending Recovery OTP...' : 'Send 6-Digit Gmail Recovery OTP →'}
                      </button>
                    </form>
                  )}

                  {forgotStep === 2 && (
                    <form onSubmit={handleVerifyForgotOtp} className="space-y-3">
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-2.5 flex items-center justify-between gap-2">
                        <span>
                          OTP sent to{' '}
                          <strong className="font-mono text-light-primary">
                            {forgotMaskedEmail || 'registered email'}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setForgotStep(1)}
                          className="text-light-secondary font-semibold hover:underline cursor-pointer"
                        >
                          Back
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={forgotOtp}
                        onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 6-digit recovery OTP"
                        className="w-full min-h-[46px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-lg tracking-[0.35em] text-center"
                      />
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-light-on-surface-variant">Expires in 5 minutes</span>
                        <button
                          type="button"
                          disabled={busy || forgotCooldown > 0}
                          onClick={(e) => void handleRequestForgotOtp(e)}
                          className="font-semibold text-light-secondary hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {forgotCooldown > 0 ? `Resend OTP in ${forgotCooldown}s` : 'Resend OTP'}
                        </button>
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Verifying OTP...' : 'Verify Recovery OTP →'}
                      </button>
                    </form>
                  )}

                  {forgotStep === 3 && (
                    <form onSubmit={handleCompleteForgotReset} className="space-y-3">
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          New Password (8+ chars, upper, lower, digit &amp; symbol)
                        </label>
                        <div className="relative">
                          <input
                            type={showForgotPassword ? 'text' : 'password'}
                            value={forgotNewPassword}
                            onChange={(e) => setForgotNewPassword(e.target.value)}
                            placeholder="Create new strong password"
                            className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowForgotPassword((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-lg">
                              {showForgotPassword ? 'visibility_off' : 'visibility'}
                            </span>
                          </button>
                        </div>
                        <p className="text-[11px] text-light-on-surface-variant mt-1">
                          Strength: <strong>{forgotPwStrength.label}</strong>
                        </p>
                      </div>
                      <div>
                        <label className="block font-label font-semibold text-light-primary mb-1">
                          Confirm New Password
                        </label>
                        <input
                          type="password"
                          value={forgotConfirmPassword}
                          onChange={(e) => setForgotConfirmPassword(e.target.value)}
                          placeholder="Confirm new password"
                          className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Resetting Password...' : 'Save New Password'}
                      </button>
                    </form>
                  )}

                  {/* Collapsible Admin-Assisted Fallback */}
                  <div className="pt-2 border-t border-light-outline-variant/50 space-y-2">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => setShowAdminAssistedFallback((v) => !v)}
                        className="text-[11px] text-light-on-surface-variant hover:text-light-primary underline cursor-pointer"
                      >
                        {showAdminAssistedFallback
                          ? 'Hide Admin-Assisted Recovery'
                          : 'No access to your email? Request Admin-Assisted Recovery'}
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
                          className="w-full min-h-[40px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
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
                            setForgotStep(1);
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
                      <span>Remember me (7 days)</span>
                    </label>

                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-sm font-semibold hover:bg-light-secondary cursor-pointer"
                    >
                      {busy ? 'Signing In...' : 'Sign In to Global Portal'}
                    </button>
                  </form>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGoogleLogin('igcse')}
                    className="w-full min-h-[44px] px-4 rounded-lg bg-light-primary-container/50 text-light-primary font-label text-xs font-semibold hover:bg-light-primary-container transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-base">language</span>
                    <span>Continue with Google (Dubai, London, Singapore IGCSE / A-Level)</span>
                  </button>
                </div>
              )}

              {/* INTERNATIONAL STUDENT: OPTION A (EMAIL) & OPTION B (MOBILE + PASSWORD) REGISTER */}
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
                      {intlMethod === 'email' ? 'Gmail / Email Address *' : 'Optional Email Address'}
                    </label>
                    <input
                      type="email"
                      value={intlEmail}
                      onChange={(e) => setIntlEmail(e.target.value)}
                      placeholder="scholar@example.com"
                      className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                    />
                  </div>

                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      {intlMethod === 'international_mobile'
                        ? `International Mobile (${intlCountryCode}) *`
                        : `Optional Mobile (${intlCountryCode})`}
                    </label>
                    <div className="flex gap-2">
                      <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono font-bold">
                        {intlCountryCode}
                      </span>
                      <input
                        type="tel"
                        value={intlPhone}
                        onChange={(e) => setIntlPhone(e.target.value.replace(/\D/g, ''))}
                        placeholder="Mobile digits"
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
                      <input
                        type={showIntlPassword ? 'text' : 'password'}
                        value={intlPassword}
                        onChange={(e) => setIntlPassword(e.target.value)}
                        placeholder="8+ strong password"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                    </div>
                    <div>
                      <label className="block font-label font-semibold text-light-primary mb-1">
                        Confirm Password
                      </label>
                      <input
                        type="password"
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
                    className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary cursor-pointer"
                  >
                    {busy ? 'Creating International Account...' : 'Create International Student Account'}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ================================================================
              TEACHER TAB (MOBILE/EMAIL + PASSWORD & GMAIL OTP ACTIVATION/RECOVERY)
              ================================================================ */}
          {roleTab === 'teacher' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {(
                  [
                    { id: 'signin', label: 'Faculty Sign In' },
                    { id: 'activate', label: 'Activate Account (Gmail OTP)' },
                    { id: 'forgot', label: 'Forgot Password' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setTeacherMode(m.id);
                      setActivateStep(1);
                      setForgotStep(1);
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
                          value={teacherIdentifier}
                          onChange={(e) => setTeacherIdentifier(e.target.value)}
                          placeholder="10-digit mobile or faculty@gmail.com"
                          className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block font-label text-xs font-semibold text-light-primary">Password</label>
                        <button
                          type="button"
                          onClick={() => {
                            setTeacherMode('forgot');
                            setForgotStep(1);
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
                          value={teacherPassword}
                          onChange={(e) => setTeacherPassword(e.target.value)}
                          placeholder="Enter faculty password"
                          className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowTeacherPassword((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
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
                      <span>Remember me (7 days)</span>
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary cursor-pointer"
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

              {teacherMode === 'activate' && (
                <div className="space-y-4">
                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 text-xs space-y-1">
                    <p className="font-semibold text-light-primary">
                      First-Time Faculty / Branch Staff Account Activation
                    </p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      Enter your pre-registered mobile number to receive a 6-digit OTP at your registered Gmail address
                      and create your personal PBKDF2-SHA256 password.
                    </p>
                  </div>

                  {activateStep === 1 && (
                    <form onSubmit={handleRequestActivationOtp} className="space-y-3 text-xs">
                      <div className="flex gap-2">
                        <select
                          value={activateCountryCode}
                          onChange={(e) => setActivateCountryCode(e.target.value)}
                          className="min-h-[44px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono font-bold text-xs"
                        >
                          <option value="+91">+91</option>
                          {INTL_COUNTRIES.map((c) => (
                            <option key={c.name} value={c.code}>
                              {c.code}
                            </option>
                          ))}
                        </select>
                        <input
                          type="tel"
                          required
                          value={activatePhone}
                          onChange={(e) => setActivatePhone(e.target.value.replace(/\D/g, ''))}
                          placeholder="Registered 10-digit mobile number"
                          className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                        />
                      </div>
                      <input
                        type="email"
                        value={activateEmailConfirm}
                        onChange={(e) => setActivateEmailConfirm(e.target.value)}
                        placeholder="Optional email confirmation"
                        className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? 'Sending Gmail OTP...' : 'Send 6-Digit Faculty Activation OTP →'}
                      </button>
                    </form>
                  )}

                  {activateStep === 2 && (
                    <form onSubmit={handleVerifyActivationOtp} className="space-y-3 text-xs">
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-2.5 flex items-center justify-between">
                        <span>
                          Sent to{' '}
                          <strong className="font-mono text-light-primary">
                            {activateMaskedEmail || 'registered email'}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setActivateStep(1)}
                          className="text-light-secondary font-semibold hover:underline cursor-pointer"
                        >
                          Back
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={activateOtp}
                        onChange={(e) => setActivateOtp(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 6-digit OTP"
                        className="w-full min-h-[46px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-lg tracking-[0.35em] text-center"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busy || activateCooldown > 0}
                          onClick={(e) => void handleRequestActivationOtp(e)}
                          className="font-semibold text-light-secondary hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {activateCooldown > 0 ? `Resend OTP in ${activateCooldown}s` : 'Resend OTP'}
                        </button>
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                      >
                        {busy ? 'Verifying...' : 'Verify Gmail OTP →'}
                      </button>
                    </form>
                  )}

                  {activateStep === 3 && (
                    <form onSubmit={handleCompleteActivation} className="space-y-3 text-xs">
                      <input
                        type={showActivatePassword ? 'text' : 'password'}
                        value={activatePassword}
                        onChange={(e) => setActivatePassword(e.target.value)}
                        placeholder="Create strong password (8+ chars, mixed case, digit, symbol)"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <p className="text-[11px] text-light-on-surface-variant">
                        Strength: <strong>{activatePwStrength.label}</strong>
                      </p>
                      <input
                        type="password"
                        value={activateConfirmPassword}
                        onChange={(e) => setActivateConfirmPassword(e.target.value)}
                        placeholder="Confirm personal password"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                      >
                        {busy ? 'Activating...' : 'Activate Faculty Account & Sign In'}
                      </button>
                    </form>
                  )}
                </div>
              )}

              {teacherMode === 'forgot' && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-1">
                    <p className="font-semibold text-light-primary">Faculty Password Recovery (Gmail OTP)</p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      Verify your identity via a 6-digit OTP sent to your registered faculty Gmail address.
                    </p>
                  </div>

                  {forgotStep === 1 && (
                    <form onSubmit={handleRequestForgotOtp} className="space-y-3">
                      <div className="flex gap-2">
                        <select
                          value={forgotCountryCode}
                          onChange={(e) => setForgotCountryCode(e.target.value)}
                          className="min-h-[44px] px-2 rounded-lg border border-light-outline-variant bg-light-surface-container font-mono font-bold text-xs"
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
                          value={forgotIdentifier}
                          onChange={(e) => setForgotIdentifier(e.target.value)}
                          placeholder="Registered faculty mobile or email"
                          className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                      >
                        {busy ? 'Sending OTP...' : 'Send 6-Digit Faculty Recovery OTP →'}
                      </button>
                    </form>
                  )}

                  {forgotStep === 2 && (
                    <form onSubmit={handleVerifyForgotOtp} className="space-y-3">
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-2.5 flex items-center justify-between">
                        <span>
                          Sent to{' '}
                          <strong className="font-mono text-light-primary">
                            {forgotMaskedEmail || 'registered email'}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setForgotStep(1)}
                          className="text-light-secondary font-semibold hover:underline cursor-pointer"
                        >
                          Back
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={forgotOtp}
                        onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 6-digit recovery OTP"
                        className="w-full min-h-[46px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-lg tracking-[0.35em] text-center"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busy || forgotCooldown > 0}
                          onClick={(e) => void handleRequestForgotOtp(e)}
                          className="font-semibold text-light-secondary hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {forgotCooldown > 0 ? `Resend OTP in ${forgotCooldown}s` : 'Resend OTP'}
                        </button>
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                      >
                        {busy ? 'Verifying...' : 'Verify Recovery OTP →'}
                      </button>
                    </form>
                  )}

                  {forgotStep === 3 && (
                    <form onSubmit={handleCompleteForgotReset} className="space-y-3">
                      <input
                        type={showForgotPassword ? 'text' : 'password'}
                        value={forgotNewPassword}
                        onChange={(e) => setForgotNewPassword(e.target.value)}
                        placeholder="New strong password (8+ chars)"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <p className="text-[11px] text-light-on-surface-variant">
                        Strength: <strong>{forgotPwStrength.label}</strong>
                      </p>
                      <input
                        type="password"
                        value={forgotConfirmPassword}
                        onChange={(e) => setForgotConfirmPassword(e.target.value)}
                        placeholder="Confirm new password"
                        className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                      >
                        {busy ? 'Saving...' : 'Reset Faculty Password'}
                      </button>
                    </form>
                  )}

                  <div className="pt-2 border-t border-light-outline-variant/50 flex items-center justify-between">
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
                        className="w-full min-h-[40px] rounded-lg border border-light-outline-variant font-label font-semibold text-light-primary cursor-pointer"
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
              ADMIN TAB (+91 7319785754 SUPER ADMIN + GMAIL OTP RECOVERY)
              ================================================================ */}
          {roleTab === 'admin' && (
            <div className="space-y-4">
              <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 text-xs flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-light-primary">
                    {adminStatus.initialized ? 'Super Admin & Staff Login' : 'Initial Super Admin Setup Required'}
                  </p>
                  <p className="text-[11px] text-light-on-surface-variant">
                    Authorized ID: <span className="font-mono font-bold">{adminStatus.maskedMobile}</span> • No OTP on normal login
                  </p>
                </div>
                {adminStatus.initialized && (
                  <button
                    type="button"
                    onClick={() => {
                      setAdminMode((m) => (m === 'signin' ? 'forgot' : 'signin'));
                      setForgotStep(1);
                      clearFeedback();
                    }}
                    className="text-[11px] font-label font-semibold text-light-secondary hover:underline shrink-0 cursor-pointer"
                  >
                    {adminMode === 'signin' ? 'Forgot Password / Recovery' : 'Back to Sign In'}
                  </button>
                )}
              </div>

              {!adminStatus.initialized ? (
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
                      Confirm Password
                    </label>
                    <input
                      type="password"
                      value={adminConfirmPassword}
                      onChange={(e) => setAdminConfirmPassword(e.target.value)}
                      placeholder="Confirm password"
                      className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                    />
                  </div>

                  {/* Server Verification Proof: Gmail OTP or Bootstrap Key */}
                  <div className="rounded-xl bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-light-primary">
                        Server Ownership Verification ({adminStatus.maskedAdminEmail || 'ed***@gmail.com'})
                      </span>
                      <button
                        type="button"
                        onClick={() => setAdminUseKeyMode((v) => !v)}
                        className="text-[11px] font-semibold text-light-secondary hover:underline cursor-pointer"
                      >
                        {adminUseKeyMode ? 'Use Gmail OTP' : 'Have Bootstrap Key?'}
                      </button>
                    </div>

                    {!adminUseKeyMode ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy || adminSetupCooldown > 0}
                            onClick={() => void handleRequestAdminSetupOtp()}
                            className="px-3 min-h-[38px] rounded-lg border border-light-primary text-light-primary font-label font-semibold hover:bg-light-primary-container/40 disabled:opacity-50 cursor-pointer"
                          >
                            {adminSetupCooldown > 0
                              ? `Resend OTP (${adminSetupCooldown}s)`
                              : adminSetupChallengeId
                                ? 'Resend Setup OTP'
                                : 'Send 6-Digit Setup OTP to Admin Gmail'}
                          </button>
                          {adminSetupMaskedEmail && (
                            <span className="self-center text-[11px] text-on-success-container font-mono">
                              Sent to {adminSetupMaskedEmail}
                            </span>
                          )}
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={adminSetupOtp}
                          onChange={(e) => setAdminSetupOtp(e.target.value.replace(/\D/g, ''))}
                          placeholder="Enter 6-digit verification OTP from Admin Gmail"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-sm tracking-[0.25em] text-center"
                        />
                      </div>
                    ) : (
                      <input
                        type="password"
                        value={adminBootstrapKey}
                        onChange={(e) => setAdminBootstrapKey(e.target.value)}
                        placeholder="Enter server ADMIN_BOOTSTRAP_KEY"
                        className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-xs"
                      />
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary cursor-pointer"
                  >
                    {busy ? 'Creating Secure Hash...' : 'Verify & Initialize Super Admin Account'}
                  </button>
                </form>
              ) : adminMode === 'signin' ? (
                <form onSubmit={handleAdminMobileLogin} className="space-y-3 text-xs">
                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      Admin Mobile (+91) or Email
                    </label>
                    <div className="flex gap-2">
                      <span className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface-container flex items-center font-mono font-bold">
                        +91 / ID
                      </span>
                      <input
                        type="text"
                        value={adminPhone}
                        onChange={(e) => setAdminPhone(e.target.value)}
                        placeholder="7319785754 or educationrevolution90@gmail.com"
                        className="flex-1 min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-label font-semibold text-light-primary mb-1">
                      Administrator Password
                    </label>
                    <div className="relative">
                      <input
                        type={showAdminPassword ? 'text' : 'password'}
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        placeholder="Enter administrator password"
                        className="w-full min-h-[44px] px-3 pr-11 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAdminPassword((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-light-outline cursor-pointer"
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
                    <span>Remember me (7 days)</span>
                  </label>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-bold hover:bg-light-secondary cursor-pointer"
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
                        setAdminRecoveryMethod('email_otp');
                        setForgotStep(1);
                        clearFeedback();
                      }}
                      className={`min-h-[36px] rounded-md font-label font-semibold cursor-pointer ${
                        adminRecoveryMethod === 'email_otp'
                          ? 'bg-light-primary text-light-on-primary'
                          : 'text-light-on-surface-variant'
                      }`}
                    >
                      Gmail OTP Recovery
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

                  {adminRecoveryMethod === 'email_otp' ? (
                    <>
                      <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 space-y-1">
                        <p className="font-title font-bold text-light-primary">
                          Administrator Recovery via Registered Gmail OTP
                        </p>
                        <p className="text-[11px] text-light-on-surface-variant">
                          Paid SMS OTP is disabled. Request a 6-digit recovery code sent strictly to your verified
                          administrator Gmail address (<span className="font-mono">educationrevolution90@gmail.com</span>{' '}
                          or staff email).
                        </p>
                      </div>

                      {forgotStep === 1 && (
                        <form onSubmit={handleRequestForgotOtp} className="space-y-3">
                          <input
                            type="text"
                            value={forgotIdentifier}
                            onChange={(e) => setForgotIdentifier(e.target.value)}
                            placeholder="7319785754 or educationrevolution90@gmail.com"
                            className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm font-mono"
                          />
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                          >
                            {busy ? 'Sending Gmail OTP...' : 'Send 6-Digit Admin Recovery OTP →'}
                          </button>
                        </form>
                      )}

                      {forgotStep === 2 && (
                        <form onSubmit={handleVerifyForgotOtp} className="space-y-3">
                          <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-2.5 flex items-center justify-between">
                            <span>
                              Sent to{' '}
                              <strong className="font-mono text-light-primary">
                                {forgotMaskedEmail || 'registered email'}
                              </strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => setForgotStep(1)}
                              className="text-light-secondary font-semibold hover:underline cursor-pointer"
                            >
                              Back
                            </button>
                          </div>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={forgotOtp}
                            onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                            placeholder="Enter 6-digit OTP"
                            className="w-full min-h-[46px] px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono text-lg tracking-[0.35em] text-center"
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={busy || forgotCooldown > 0}
                              onClick={(e) => void handleRequestForgotOtp(e)}
                              className="font-semibold text-light-secondary hover:underline disabled:opacity-50 cursor-pointer"
                            >
                              {forgotCooldown > 0 ? `Resend OTP in ${forgotCooldown}s` : 'Resend OTP'}
                            </button>
                          </div>
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                          >
                            {busy ? 'Verifying...' : 'Verify Admin OTP →'}
                          </button>
                        </form>
                      )}

                      {forgotStep === 3 && (
                        <form onSubmit={handleCompleteForgotReset} className="space-y-3">
                          <input
                            type={showForgotPassword ? 'text' : 'password'}
                            value={forgotNewPassword}
                            onChange={(e) => setForgotNewPassword(e.target.value)}
                            placeholder="New Super Admin password (8+ chars)"
                            className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                          <p className="text-[11px] text-light-on-surface-variant">
                            Strength: <strong>{forgotPwStrength.label}</strong>
                          </p>
                          <input
                            type="password"
                            value={forgotConfirmPassword}
                            onChange={(e) => setForgotConfirmPassword(e.target.value)}
                            placeholder="Confirm new password"
                            className="w-full min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                          />
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label font-bold hover:bg-light-secondary cursor-pointer"
                          >
                            {busy ? 'Updating...' : 'Reset Administrator Password'}
                          </button>
                        </form>
                      )}
                    </>
                  ) : (
                    <form onSubmit={handleAdminEmergencyRecover} className="space-y-3">
                      <div className="rounded-lg bg-warning-container/50 border border-warning/40 p-3 space-y-1">
                        <p className="font-title font-bold text-light-primary">
                          Emergency Super Admin Recovery (Server Bootstrap Key)
                        </p>
                        <p className="text-[11px] text-light-on-surface-variant">
                          Fallback when email OTP is unavailable: verify with your registered Super Admin identity and
                          server <code className="font-mono">ADMIN_BOOTSTRAP_KEY</code>. Resets password, clears lockouts,
                          and revokes all prior sessions.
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
                  Or Bootstrap Google Admin
                </span>
                <div className="flex-grow border-t border-light-outline-variant/60" />
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGoogleLogin('cbse')}
                className="w-full min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container flex items-center justify-center gap-2 cursor-pointer"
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
