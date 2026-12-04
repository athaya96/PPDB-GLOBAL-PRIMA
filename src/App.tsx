import { useState } from 'react';
import { AdminPortal } from './components/AdminPortal';
import { ApplicantPortal } from './components/ApplicantPortal';
import { AuthPages } from './components/AuthPages';
import { PublicPages } from './components/PublicPages';
import { setAuthToken } from './lib/api';
import type { AdminRoute, ApplicantRoute, AuthUser, PublicRoute } from './types';

type ActivePortal = 'public' | 'applicant' | 'admin';

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [portal, setPortal] = useState<ActivePortal>('public');
  const [publicRoute, setPublicRoute] = useState<PublicRoute>('home');
  const [applicantRoute, setApplicantRoute] = useState<ApplicantRoute>('dashboard');
  const [adminRoute, setAdminRoute] = useState<AdminRoute>('dashboard');

  const handleAuthSuccess = (authedUser: AuthUser) => {
    setUser(authedUser);
    if (authedUser.role === 'admin') {
      setAdminRoute('dashboard');
      setPortal('admin');
    } else {
      setApplicantRoute('dashboard');
      setPortal('applicant');
    }
  };

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
    setPublicRoute('home');
    setPortal('public');
  };

  const handleOpenPortal = () => {
    if (!user) {
      setPublicRoute('login');
      setPortal('public');
      return;
    }
    setPortal(user.role === 'admin' ? 'admin' : 'applicant');
  };

  const handleOpenSelection = () => {
    if (!user) {
      setPublicRoute('login');
      setPortal('public');
      return;
    }
    if (user.role === 'admin') {
      setAdminRoute('graduation');
      setPortal('admin');
      return;
    }
    setApplicantRoute('selection');
    setPortal('applicant');
  };

  if (portal === 'applicant' && user && user.role === 'applicant') {
    return (
      <ApplicantPortal
        user={user}
        route={applicantRoute}
        onSelectRoute={setApplicantRoute}
        onGoPublic={() => {
          setPublicRoute('home');
          setPortal('public');
        }}
        onLogout={handleLogout}
        onUserUpdated={setUser}
      />
    );
  }

  if (portal === 'admin' && user && user.role === 'admin') {
    return (
      <AdminPortal
        user={user}
        route={adminRoute}
        onSelectRoute={setAdminRoute}
        onGoPublic={() => {
          setPublicRoute('home');
          setPortal('public');
        }}
        onLogout={handleLogout}
        onUserUpdated={setUser}
      />
    );
  }

  if (publicRoute === 'login' || publicRoute === 'register' || publicRoute === 'forgot-password') {
    return (
      <AuthPages
        mode={publicRoute}
        onNavigate={(next) => setPublicRoute(next)}
        onAuthSuccess={handleAuthSuccess}
      />
    );
  }

  return (
    <PublicPages
      route={publicRoute}
      user={user}
      onNavigate={(next) => setPublicRoute(next)}
      onOpenPortal={handleOpenPortal}
      onOpenSelection={handleOpenSelection}
    />
  );
}
