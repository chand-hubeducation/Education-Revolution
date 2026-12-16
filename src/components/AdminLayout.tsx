import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from './SafeImage';
import { RouteId } from '../types';
import { isSuperAdminRole } from '../services/authService';

interface AdminLayoutProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ title, subtitle, children }) => {
  const {
    route,
    navigate,
    activeBranch,
    setActiveBranch,
    currentUser,
    signOut,
    logoutAllDevices,
    adminNotificationCounts,
  } = useApp();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const isBranchLocked =
    currentUser?.role === 'branch_manager' ||
    (currentUser?.role === 'admin' && currentUser?.branchScope !== 'all');

  const navItems: { id: RouteId; label: string; icon: string }[] = [
    { id: 'admin', label: 'Admin Dashboard', icon: 'dashboard' },
    { id: 'admin-students', label: 'Student Management', icon: 'group' },
    { id: 'admin-fees', label: 'Fee Management', icon: 'payments' },
    { id: 'classroom', label: 'Live Classroom', icon: 'cast_for_education' },
    { id: 'videos', label: 'Video Lectures', icon: 'play_circle' },
    { id: 'science-lab', label: 'Virtual Science Lab', icon: 'science' },
    { id: 'library', label: 'Study Materials', icon: 'menu_book' },
    { id: 'exam', label: 'Online CBT Exam', icon: 'quiz' },
  ];

  const initials = (currentUser?.displayName || 'ERI Admin')
    .split(' ')
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || 'EA';

  return (
    <div className="min-h-screen flex bg-light-background text-light-on-background overflow-x-hidden">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/45 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-light-primary text-light-on-primary flex flex-col justify-between transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="p-5 flex items-center justify-between gap-3 border-b border-light-on-primary/15">
            <div className="flex items-center gap-3">
              <SafeImage
                src={IMAGES.logo}
                alt="Education Revolution Institute Logo"
                className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
                fallbackText="ERI"
              />
              <div>
                <p className="font-display text-sm leading-tight">ERI Admin ERP</p>
                <p className="text-[11px] text-light-primary-container/80">Multi-Branch Control</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden p-1.5 rounded text-light-primary-container hover:text-white cursor-pointer"
              aria-label="Close sidebar"
            >
              <span className="material-symbols-outlined text-lg">close</span>
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  navigate(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2.5 px-3 min-h-[42px] rounded-lg font-label text-xs font-semibold transition-colors cursor-pointer ${
                  route === item.id
                    ? 'bg-light-secondary text-light-on-secondary'
                    : 'text-light-primary-container hover:bg-light-on-primary/10'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-lg">{item.icon}</span>
                  <span>{item.label}</span>
                </span>
                {item.id === 'admin' && adminNotificationCounts.unreadCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-light-error text-light-on-error font-mono text-[10px] font-bold">
                    {adminNotificationCounts.unreadCount}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-light-on-primary/15 space-y-2">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="w-full min-h-[40px] px-3 rounded-lg bg-light-on-primary/10 hover:bg-light-on-primary/20 text-xs font-label font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-sm">public</span>
            <span>View Public Website</span>
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full min-h-[40px] px-3 rounded-lg text-xs font-label text-light-primary-container hover:text-light-on-primary flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-sm">logout</span>
            <span>Sign Out</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmLogoutAll(true)}
            className="w-full min-h-[38px] px-3 rounded-lg border border-light-on-primary/20 text-[11px] font-label text-light-primary-container hover:bg-light-on-primary/10 hover:text-light-on-primary flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-sm">devices_off</span>
            <span>Logout All Devices</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="lg:hidden min-w-[44px] min-h-[44px] flex items-center justify-center rounded-md border border-light-outline-variant text-light-primary cursor-pointer"
              aria-label="Toggle admin sidebar"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg text-light-primary leading-tight truncate">{title}</h1>
              <p className="text-xs text-light-on-surface-variant truncate">{subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                if (route !== 'admin') navigate('admin');
                window.setTimeout(() => {
                  document.getElementById('admin-notification-center')?.scrollIntoView({ behavior: 'smooth' });
                }, 80);
              }}
              className="relative min-w-[40px] min-h-[40px] rounded-lg border border-light-outline-variant bg-light-surface flex items-center justify-center text-light-primary hover:bg-light-surface-container cursor-pointer"
              aria-label="Admin Notification Center"
            >
              <span className="material-symbols-outlined text-lg">notifications</span>
              {adminNotificationCounts.unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 min-w-[18px] h-[18px] rounded-full bg-light-error text-light-on-error font-mono text-[10px] font-bold flex items-center justify-center">
                  {adminNotificationCounts.unreadCount}
                </span>
              )}
            </button>

            <select
              value={activeBranch}
              onChange={(e) => setActiveBranch(e.target.value)}
              disabled={isBranchLocked}
              title={
                isBranchLocked
                  ? `Access scoped to ${currentUser?.branchId}`
                  : 'Select active campus branch'
              }
              className="h-10 max-w-[170px] sm:max-w-none px-2.5 sm:px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold text-light-primary disabled:opacity-75"
            >
              {!isBranchLocked && <option>All Branches (Sobhan + Allalpatti)</option>}
              {(!isBranchLocked || currentUser?.branchId === 'sobhan') && (
                <option>Sobhan Branch (Deeh Tola)</option>
              )}
              {(!isBranchLocked || currentUser?.branchId === 'allalpatti') && (
                <option>Allalpatti Branch</option>
              )}
              {(!isBranchLocked || currentUser?.branchId === 'online-global') && (
                <option>Global Online Wing</option>
              )}
            </select>

            <div className="hidden sm:flex items-center gap-2 pl-2 border-l border-light-outline-variant/60">
              <div className="w-8 h-8 rounded-full bg-light-primary text-light-on-primary font-label text-xs font-bold flex items-center justify-center">
                {initials}
              </div>
              <div className="text-left">
                <p className="font-title text-xs font-bold text-light-primary">
                  {currentUser?.displayName || 'ERI Administrator'}
                </p>
                <p className="text-[10px] text-light-on-surface-variant">
                  {isSuperAdminRole(currentUser?.role)
                    ? `Super Admin (${currentUser?.phoneNumber || currentUser?.email || 'Root'})`
                    : currentUser?.role === 'admin'
                    ? `Admin (${currentUser?.branchScope === 'all' ? 'All Branches' : currentUser?.branchId})`
                    : `Branch Manager (${currentUser?.branchId || 'scoped'})`}
                </p>
              </div>
            </div>
          </div>
        </header>

        <main className="p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">{children}</main>
      </div>

      {confirmLogoutAll && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl border border-light-outline-variant/60">
            <h3 className="font-display text-base text-light-primary">Logout All Devices?</h3>
            <p className="text-xs text-light-on-surface-variant leading-relaxed">
              This will revoke all active session tokens across all browsers and devices for your account, including this current session.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={revokingAll}
                onClick={() => setConfirmLogoutAll(false)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant text-xs font-semibold text-light-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={revokingAll}
                onClick={async () => {
                  setRevokingAll(true);
                  try {
                    await logoutAllDevices();
                  } finally {
                    setRevokingAll(false);
                    setConfirmLogoutAll(false);
                  }
                }}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {revokingAll ? 'Revoking...' : 'Confirm Logout All'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
