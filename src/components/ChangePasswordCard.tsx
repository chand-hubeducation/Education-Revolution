import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { changePasswordApi } from '../services/apiService';

function validateStrongPassword(pw: string): {
  valid: boolean;
  hasMinLen: boolean;
  hasLower: boolean;
  hasUpper: boolean;
  hasDigit: boolean;
  hasSpecial: boolean;
} {
  const hasMinLen = pw.length >= 8;
  const hasLower = /[a-z]/.test(pw);
  const hasUpper = /[A-Z]/.test(pw);
  const hasDigit = /\d/.test(pw);
  const hasSpecial = /[^A-Za-z0-9]/.test(pw);
  return {
    valid: hasMinLen && hasLower && hasUpper && hasDigit && hasSpecial,
    hasMinLen,
    hasLower,
    hasUpper,
    hasDigit,
    hasSpecial,
  };
}

export const ChangePasswordCard: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { currentUser, setCurrentUser, showToast } = useApp();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!currentUser) return null;

  const isFirebaseOnly = currentUser.authSource === 'firebase';
  const rules = validateStrongPassword(newPassword);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!currentPassword || !newPassword || !confirmPassword) {
      setErrorMsg('Enter your current password, new password, and confirmation.');
      return;
    }
    if (!rules.valid) {
      setErrorMsg(
        'New password must be 8+ characters with uppercase, lowercase, a number, and a special character.'
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    if (currentPassword === newPassword) {
      setErrorMsg('New password must be different from your current password.');
      return;
    }

    setBusy(true);
    try {
      const res = await changePasswordApi({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      setCurrentUser({ ...res.user, authSource: 'eri_session' });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      const msg = 'Password updated with PBKDF2-SHA256 hashing. Prior sessions were revoked.';
      setSuccessMsg(msg);
      showToast(msg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={`rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 ${
        compact ? 'p-4' : 'p-5'
      } space-y-3.5`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-light-secondary">lock_reset</span>
          <div>
            <h2 className="font-title text-sm sm:text-base font-bold text-light-primary">
              Account Security &amp; Password Management
            </h2>
            <p className="text-[11px] text-light-on-surface-variant">
              Strict zero-visibility privacy: only you control your password via verified PBKDF2-SHA256 hashing.
            </p>
          </div>
        </div>
        <span className="px-2 py-0.5 rounded bg-light-surface-container font-mono text-[10px] font-semibold text-light-primary">
          ID: {currentUser.studentId || currentUser.uid}
        </span>
      </div>

      {isFirebaseOnly ? (
        <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-3 text-xs text-light-on-surface-variant">
          Your current session is authenticated through Google Sign-In. Password settings for Google Workspace or
          Gmail accounts are managed directly in your Google Account security settings.
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg bg-light-error-container/70 border border-light-error/30 p-2.5 text-light-on-error-container font-medium"
            >
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div className="rounded-lg bg-success-container/60 border border-success/30 p-2.5 text-on-success-container font-semibold">
              {successMsg}
            </div>
          )}

          <div>
            <label className="block font-label font-semibold text-light-primary mb-1">Current Password *</label>
            <div className="relative">
              <input
                type={showCurrent ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Verify current password"
                className="w-full min-h-[42px] px-3 pr-10 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-light-outline hover:text-light-primary cursor-pointer"
                aria-label="Toggle current password visibility"
              >
                <span className="material-symbols-outlined text-base">
                  {showCurrent ? 'visibility_off' : 'visibility'}
                </span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-label font-semibold text-light-primary mb-1">New Password *</label>
              <div className="relative">
                <input
                  type={showNew ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="8+ strong password"
                  className="w-full min-h-[42px] px-3 pr-10 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowNew((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-light-outline hover:text-light-primary cursor-pointer"
                  aria-label="Toggle new password visibility"
                >
                  <span className="material-symbols-outlined text-base">
                    {showNew ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>
            <div>
              <label className="block font-label font-semibold text-light-primary mb-1">Confirm New Password *</label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="Re-enter new password"
                className="w-full min-h-[42px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-sm"
              />
            </div>
          </div>

          {newPassword.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[10px] font-label">
              {[
                { ok: rules.hasMinLen, text: '8+ chars' },
                { ok: rules.hasUpper, text: 'Uppercase' },
                { ok: rules.hasLower, text: 'Lowercase' },
                { ok: rules.hasDigit, text: 'Number' },
                { ok: rules.hasSpecial, text: 'Symbol' },
              ].map((item) => (
                <span
                  key={item.text}
                  className={`px-2 py-1 rounded text-center font-semibold ${
                    item.ok
                      ? 'bg-success-container text-on-success-container'
                      : 'bg-light-surface-container text-light-on-surface-variant'
                  }`}
                >
                  {item.ok ? '✓ ' : ''}
                  {item.text}
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-light-on-surface-variant">
              Changing your password signs out older browsers automatically.
            </span>
            <button
              type="submit"
              disabled={busy}
              className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer shrink-0"
            >
              {busy ? 'Updating...' : 'Update Password'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
};
