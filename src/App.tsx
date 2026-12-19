/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ScreenSwitcher } from './components/ScreenSwitcher';
import { ChangePasswordCard } from './components/ChangePasswordCard';
import { canAccessRoute, getDefaultRouteForUser } from './services/authService';
import { PublicHomepage } from './pages/PublicHomepage';
import { LoginPage } from './pages/LoginPage';
import { StudentPortal } from './pages/StudentPortal';
import { InternationalStudentPortal } from './pages/InternationalStudentPortal';
import { TeacherPortal } from './pages/TeacherPortal';
import { EngagementAnalytics } from './pages/EngagementAnalytics';
import { AdminDashboard } from './pages/AdminDashboard';
import { StudentManagement } from './pages/StudentManagement';
import { FeeManagement } from './pages/FeeManagement';
import { OnlineExamination } from './pages/OnlineExamination';
import { StudyMaterialLibrary } from './pages/StudyMaterialLibrary';
import { VirtualLiveClassroom } from './pages/VirtualLiveClassroom';
import { VideoLecturesDashboard } from './pages/VideoLecturesDashboard';
import { VirtualScienceLabDashboard } from './pages/VirtualScienceLabDashboard';
import { SimulationPlayer3D } from './pages/SimulationPlayer3D';

const ProtectedGate: React.FC<{
  reason: 'unauthenticated' | 'unverified_email' | 'suspended' | 'forbidden';
}> = ({ reason }) => {
  const {
    route,
    navigate,
    setIntendedRoute,
    setLoginInitialMode,
    currentUser,
    firebaseUser,
    setCurrentUser,
    signOut,
    showToast,
  } = useApp();

  const handleResendVerification = async () => {
    if (!firebaseUser) return;
    try {
      const { resendFirebaseVerificationEmail } = await import('./services/authService');
      await resendFirebaseVerificationEmail();
      showToast('Verification email re-sent. Please check your inbox and spam folder.');
    } catch (err) {
      const { formatAuthError } = await import('./services/authService');
      showToast(formatAuthError(err));
    }
  };

  const handleRefreshVerification = async () => {
    if (!firebaseUser) return;
    try {
      const { refreshFirebaseVerificationAndExchange, formatAuthError } = await import('./services/authService');
      const profile = await refreshFirebaseVerificationAndExchange(true);
      if (profile && profile.emailVerified) {
        setCurrentUser(profile);
        showToast('Email verified. Portal unlocked!');
      } else {
        showToast('Email is still unverified. Click the verification link in your inbox or spam folder first.');
      }
    } catch (err) {
      const { formatAuthError } = await import('./services/authService');
      showToast(formatAuthError(err));
    }
  };

  return (
    <div className="min-h-screen bg-light-background flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant p-7 space-y-4 shadow-md text-center">
        <div className="w-12 h-12 rounded-xl bg-light-primary-container text-light-primary mx-auto flex items-center justify-center">
          <span className="material-symbols-outlined text-2xl">
            {reason === 'unauthenticated'
              ? 'lock'
              : reason === 'unverified_email'
              ? 'mark_email_unread'
              : reason === 'suspended'
              ? 'block'
              : 'gpp_maybe'}
          </span>
        </div>
        <h1 className="font-display text-xl text-light-primary">
          {reason === 'unauthenticated'
            ? 'Authentication Required'
            : reason === 'unverified_email'
            ? 'Verification Required'
            : reason === 'suspended'
            ? 'Account Inactive or Suspended'
            : 'Role Access Restricted'}
        </h1>
        <p className="text-xs text-light-on-surface-variant leading-relaxed">
          {reason === 'unauthenticated'
            ? 'Please sign in with your Education Revolution Institute account to access protected academic portals.'
            : reason === 'unverified_email'
            ? `A verification link was sent to ${currentUser?.email || 'your email'}. Open your inbox or spam folder, verify your email, and click "I Verified My Email" to unlock academic workspaces.`
            : reason === 'suspended'
            ? currentUser?.admissionStatus === 'Rejected'
              ? 'Your admission application was marked Rejected. Please contact the Sobhan or Allalpatti administration office.'
              : 'Your account is currently suspended or inactive. Contact the Sobhan or Allalpatti administration office.'
            : `Your signed-in role (${currentUser?.role.replace('_', ' ')}) does not have permission to view this workspace.`}
        </p>
        <div className="flex flex-col sm:flex-row flex-wrap gap-2 pt-2">
          {reason === 'unauthenticated' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setIntendedRoute(route);
                  setLoginInitialMode('signin');
                  navigate('login');
                }}
                className="flex-1 py-2.5 min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
              >
                Sign In to ERI Portal
              </button>
              <button
                type="button"
                onClick={() => {
                  setIntendedRoute(route);
                  setLoginInitialMode('register');
                  navigate('login');
                }}
                className="px-4 py-2.5 min-h-[44px] rounded-lg bg-[#F59E0B] text-[#0A1F44] font-label text-xs font-bold cursor-pointer"
              >
                Register Now
              </button>
            </>
          ) : reason === 'unverified_email' ? (
            <>
              <button
                type="button"
                onClick={() => void handleRefreshVerification()}
                className="flex-1 py-2.5 min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
              >
                I Verified My Email
              </button>
              <button
                type="button"
                onClick={() => void handleResendVerification()}
                className="px-4 py-2.5 min-h-[44px] rounded-lg border border-light-primary text-light-primary font-label text-xs font-semibold cursor-pointer"
              >
                Resend Link
              </button>
            </>
          ) : currentUser && reason === 'forbidden' ? (
            <button
              type="button"
              onClick={() => navigate(getDefaultRouteForUser(currentUser))}
              className="flex-1 py-2.5 min-h-[44px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
            >
              Go to My Workspace
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => navigate('home')}
            className="px-4 py-2.5 min-h-[44px] rounded-lg border border-light-outline-variant font-label text-xs font-semibold text-light-primary cursor-pointer"
          >
            Public Homepage
          </button>
          {currentUser && (
            <button
              type="button"
              onClick={() => void signOut()}
              className="px-4 py-2.5 min-h-[44px] rounded-lg border border-light-error/40 text-light-error font-label text-xs font-semibold cursor-pointer"
            >
              Sign Out
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const ActiveScreen: React.FC = () => {
  const { route, authReady, currentUser, signOut } = useApp();

  if (!authReady && route !== 'home' && route !== 'login') {
    return (
      <div className="min-h-screen bg-light-background flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 rounded-full border-3 border-light-primary border-t-transparent animate-spin mx-auto" />
          <p className="font-label text-xs font-semibold text-light-primary">Verifying secure session...</p>
        </div>
      </div>
    );
  }

  const access = canAccessRoute(route, currentUser);
  if (!access.allowed && access.reason) {
    return <ProtectedGate reason={access.reason} />;
  }

  if (currentUser?.mustChangePassword && route !== 'home' && route !== 'login') {
    return (
      <div className="min-h-screen bg-light-background flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-xl w-full space-y-4">
          <div className="rounded-2xl bg-warning-container/70 border border-warning/40 p-4 flex items-start gap-3">
            <span className="material-symbols-outlined text-on-warning-container mt-0.5">shield_lock</span>
            <div className="space-y-1 text-xs">
              <p className="font-title text-sm font-bold text-light-primary">
                First-Login Password Update Required
              </p>
              <p className="text-light-on-surface-variant leading-relaxed">
                Your account was provisioned with a temporary password for <strong>{currentUser.displayName}</strong>.
                Create your own private password below to unlock your ERI portal. No administrator can see your new password.
              </p>
            </div>
          </div>
          <ChangePasswordCard />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void signOut()}
              className="px-4 min-h-[40px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  switch (route) {
    case 'home':
      return <PublicHomepage />;
    case 'login':
      return <LoginPage />;
    case 'student':
      return <StudentPortal />;
    case 'international':
      return <InternationalStudentPortal />;
    case 'teacher':
      return <TeacherPortal />;
    case 'teacher-analytics':
      return <EngagementAnalytics />;
    case 'admin':
      return <AdminDashboard />;
    case 'admin-students':
      return <StudentManagement />;
    case 'admin-fees':
      return <FeeManagement />;
    case 'exam':
      return <OnlineExamination />;
    case 'library':
      return <StudyMaterialLibrary />;
    case 'classroom':
      return <VirtualLiveClassroom />;
    case 'videos':
      return <VideoLecturesDashboard />;
    case 'science-lab':
      return <VirtualScienceLabDashboard />;
    case 'sim-player':
      return <SimulationPlayer3D />;
    default:
      return <PublicHomepage />;
  }
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <ActiveScreen />
        <ScreenSwitcher />
      </AppProvider>
    </ErrorBoundary>
  );
}
