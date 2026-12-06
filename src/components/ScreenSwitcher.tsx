import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { canAccessRoute } from '../services/authService';
import { RouteId } from '../types';

const GROUPS: { group: string; items: { id: RouteId; label: string; icon: string }[] }[] = [
  {
    group: 'Public & Auth',
    items: [
      { id: 'home', label: 'Public Homepage', icon: 'public' },
      { id: 'login', label: 'Portal Login', icon: 'login' },
    ],
  },
  {
    group: 'Student Experience',
    items: [
      { id: 'student', label: 'Student Portal (Mobile/CBSE)', icon: 'school' },
      { id: 'international', label: 'International Portal (IGCSE)', icon: 'language' },
      { id: 'exam', label: 'Online Examination (CBT)', icon: 'quiz' },
      { id: 'library', label: 'Study Material Library', icon: 'menu_book' },
    ],
  },
  {
    group: 'Teaching & STEM Studio',
    items: [
      { id: 'teacher', label: 'Teacher Portal', icon: 'co_present' },
      { id: 'teacher-analytics', label: 'Engagement Analytics', icon: 'insights' },
      { id: 'classroom', label: 'Virtual Live Classroom', icon: 'cast_for_education' },
      { id: 'videos', label: 'Video Lectures & Player', icon: 'play_circle' },
      { id: 'science-lab', label: 'Virtual Science Lab', icon: 'science' },
      { id: 'sim-player', label: '3D Simulation Player', icon: 'view_in_ar' },
    ],
  },
  {
    group: 'Admin ERP',
    items: [
      { id: 'admin', label: 'Admin Dashboard', icon: 'dashboard' },
      { id: 'admin-students', label: 'Student Management', icon: 'group' },
      { id: 'admin-fees', label: 'Fee Management', icon: 'payments' },
    ],
  },
];

export const ScreenSwitcher: React.FC = () => {
  const { route, navigate, toast, currentUser, signOut } = useApp();
  const [open, setOpen] = useState(false);

  return (
    <>
      {toast && (
        <div
          role="status"
          className="fixed top-4 right-4 z-[90] max-w-sm rounded-lg bg-light-primary text-light-on-primary px-4 py-3 shadow-xl border border-light-primary-container/30 flex items-center gap-2.5 text-sm font-medium"
        >
          <span className="material-symbols-outlined text-lg text-success-container">check_circle</span>
          <span>{toast}</span>
        </div>
      )}

      <div className="fixed bottom-4 right-4 z-[85]">
        {open && (
          <div className="mb-2 w-76 max-h-[75vh] overflow-y-auto rounded-xl bg-light-surface-container-lowest border border-light-outline-variant shadow-2xl p-3">
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-light-outline-variant/40">
              <div>
                <span className="font-title text-sm font-bold text-light-primary block">
                  ERI Portal Navigator
                </span>
                <span className="text-[10px] text-light-on-surface-variant">
                  {currentUser
                    ? `${currentUser.displayName} • ${currentUser.role.replace('_', ' ')}`
                    : 'Not signed in (Public access only)'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-light-on-surface-variant hover:text-light-primary p-1 rounded cursor-pointer"
                aria-label="Close screen switcher"
              >
                <span className="material-symbols-outlined text-base">close</span>
              </button>
            </div>
            <div className="space-y-3">
              {GROUPS.map((g) => (
                <div key={g.group}>
                  <p className="font-label text-[10px] uppercase tracking-wider text-light-outline px-2 mb-1 font-semibold">
                    {g.group}
                  </p>
                  <div className="space-y-0.5">
                    {g.items.map((item) => {
                      const active = route === item.id;
                      const permitted = canAccessRoute(item.id, currentUser).allowed;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            navigate(item.id);
                            setOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-light-primary text-light-on-primary'
                              : permitted
                              ? 'text-light-on-surface hover:bg-light-surface-container'
                              : 'text-light-outline hover:bg-light-surface-container-low'
                          }`}
                        >
                          <span className="flex items-center gap-2 truncate">
                            <span className="material-symbols-outlined text-base shrink-0">{item.icon}</span>
                            <span className="truncate">{item.label}</span>
                          </span>
                          {!permitted && (
                            <span className="material-symbols-outlined text-xs shrink-0" title="Restricted">
                              lock
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            {currentUser && (
              <button
                type="button"
                onClick={() => {
                  void signOut();
                  setOpen(false);
                }}
                className="mt-3 w-full py-1.5 rounded-lg border border-light-error/30 text-light-error font-label text-xs font-semibold cursor-pointer"
              >
                Sign Out
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="h-10 px-3.5 rounded-lg bg-light-primary text-light-on-primary shadow-lg border border-light-primary-container/30 flex items-center gap-2 text-xs font-semibold hover:bg-light-secondary transition-colors cursor-pointer"
          title="Navigate authorized ERI screens"
        >
          <span className="material-symbols-outlined text-base">apps</span>
          <span>Portals</span>
        </button>
      </div>
    </>
  );
};
