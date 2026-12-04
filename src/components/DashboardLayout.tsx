import React, { useState } from 'react';
import { Bell, Globe, LogOut, Menu, X } from 'lucide-react';
import type { AuthUser } from '../types';

export interface SidebarNavItem {
  id: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  badgeCount?: number;
}

interface DashboardLayoutProps {
  user: AuthUser;
  portalLabel: string;
  navItems: SidebarNavItem[];
  activeRoute: string;
  onSelectRoute: (routeId: string) => void;
  onGoPublic: () => void;
  onLogout: () => void;
  unreadNotifications?: number;
  onOpenNotifications?: () => void;
  children: React.ReactNode;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  user,
  portalLabel,
  navItems,
  activeRoute,
  onSelectRoute,
  onGoPublic,
  onLogout,
  unreadNotifications = 0,
  onOpenNotifications,
  children,
}) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-navy-900 text-slate-100">
      <div className="border-b border-white/10 px-5 py-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/905321252_1490085959884777_3565320877332388429_n_1933f40f.jpg"
              alt="Logo SMKS Global Prima Islamic School"
              className="h-10 w-10 shrink-0 rounded-full bg-white object-cover"
            />
            <div>
              <p className="text-xs font-semibold tracking-wider text-gold-400 uppercase">{portalLabel}</p>
              <p className="mt-0.5 text-sm leading-snug font-bold tracking-tight text-white">SMKS Global Prima Islamic School</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 lg:hidden"
            aria-label="Tutup menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {navItems.map(({ id, label, Icon, badgeCount }) => {
          const isActive = activeRoute === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                onSelectRoute(id);
                setSidebarOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-navy-700 font-semibold text-white'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3">
                <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-gold-400' : 'text-slate-400'}`} />
                <span>{label}</span>
              </span>
              {typeof badgeCount === 'number' && badgeCount > 0 && (
                <span className="tabular-nums font-mono text-xs font-bold text-gold-400">
                  {badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-4">
        <div className="mb-3 px-1">
          <p className="truncate text-sm font-semibold text-white">{user.name}</p>
          <p className="truncate text-xs text-slate-400">{user.email}</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onGoPublic}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 px-2.5 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            <Globe className="h-3.5 w-3.5" />
            Beranda
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-400/30 px-2.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
          >
            <LogOut className="h-3.5 w-3.5" />
            Keluar
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 lg:block">{renderSidebarContent()}</aside>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="w-72 shrink-0">{renderSidebarContent()}</div>
          <button
            type="button"
            className="flex-1 bg-slate-950/60"
            onClick={() => setSidebarOpen(false)}
            aria-label="Tutup latar menu"
          />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="no-print sticky top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 lg:hidden"
              aria-label="Buka menu navigasi"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h2 className="text-base font-semibold text-slate-800 sm:text-lg">
              {navItems.find((n) => n.id === activeRoute)?.label || portalLabel}
            </h2>
          </div>

          <div className="flex items-center gap-4">
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                className="relative inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Bell className="h-4 w-4 text-navy-800" />
                <span>Notifikasi</span>
                {unreadNotifications > 0 && (
                  <span className="tabular-nums font-semibold text-rose-600">
                    ({unreadNotifications})
                  </span>
                )}
              </button>
            )}
            <span className="hidden text-[13px] font-normal text-slate-500 sm:inline">
              Peran:{' '}
              <strong className="font-semibold text-slate-800">
                {user.role === 'admin'
                  ? user.admin_level === 'super_admin'
                    ? 'Admin Utama'
                    : 'Admin Panitia'
                  : 'Calon Siswa'}
              </strong>
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
};
