import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { AuthUser, PublicRoute } from '../types';

interface AuthPagesProps {
  mode: 'login' | 'register' | 'forgot-password';
  onNavigate: (route: PublicRoute) => void;
  onAuthSuccess: (user: AuthUser) => void;
}

interface BootstrapStatus {
  hasAdmin: boolean;
  hasEnvPasscode: boolean;
}

export const AuthPages: React.FC<AuthPagesProps> = ({
  mode,
  onNavigate,
  onAuthSuccess,
}) => {
  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [authTab, setAuthTab] = useState<'login' | 'claim-admin' | 'passcode-admin'>('login');

  // Login form
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Register form
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // Claim first admin form
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  // Env passcode login
  const [passcode, setPasscode] = useState('');

  // Forgot password
  const [forgotEmail, setForgotEmail] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<BootstrapStatus>('/api/auth/bootstrap-status')
      .then(setBootstrap)
      .catch(() => setBootstrap({ hasAdmin: true, hasEnvPasscode: false }));
  }, []);

  const clearFeedback = () => {
    setError(null);
    setNotice(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await apiFetch<{ user: AuthUser; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });
      setAuthToken(res.token);
      onAuthSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal login.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await apiFetch<{ user: AuthUser; token: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: regName,
          email: regEmail,
          phone: regPhone,
          password: regPassword,
        }),
      });
      setAuthToken(res.token);
      onAuthSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mendaftar.');
    } finally {
      setLoading(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await apiFetch<{ user: AuthUser; token: string }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({
          name: adminName,
          email: adminEmail,
          password: adminPassword,
        }),
      });
      setAuthToken(res.token);
      onAuthSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat akun admin.');
    } finally {
      setLoading(false);
    }
  };

  const handlePasscodeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await apiFetch<{ user: AuthUser; token: string }>('/api/auth/admin-passcode-login', {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      });
      setAuthToken(res.token);
      onAuthSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passcode tidak valid.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: forgotEmail }),
      });
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim permintaan.');
    } finally {
      setLoading(false);
    }
  };

  const showFirstRunClaim = bootstrap && !bootstrap.hasAdmin && !bootstrap.hasEnvPasscode;
  const showEnvPasscode = bootstrap && bootstrap.hasEnvPasscode;

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12">
      <div className="mx-auto w-full max-w-md">
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="mb-6 inline-flex items-center gap-2 text-xs font-semibold text-slate-600 hover:text-navy-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali ke Beranda PPDB
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
          <div className="mb-6">
            <div className="flex items-center gap-3">
              <img
                src="/assets/aistudio/905321252_1490085959884777_3565320877332388429_n_1933f40f.jpg"
                alt="Logo SMKS Global Prima Islamic School"
                className="h-11 w-11 shrink-0 rounded-full bg-white object-cover"
              />
              <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">SMKS Global Prima Islamic School</p>
            </div>
            <h1 className="mt-2 text-[26px] leading-tight font-bold tracking-tight text-slate-800 sm:text-[30px]">
              {mode === 'register'
                ? 'Buat Akun Pendaftar'
                : mode === 'forgot-password'
                ? 'Pemulihan Kata Sandi'
                : authTab === 'claim-admin'
                ? 'Setup Admin Pertama Kali'
                : authTab === 'passcode-admin'
                ? 'Akses Admin (Passcode)'
                : 'Masuk Portal PPDB'}
            </h1>
          </div>

          {mode === 'login' && (showFirstRunClaim || showEnvPasscode) && (
            <div className="mb-5 flex flex-wrap gap-2 border-b border-slate-200 pb-3">
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setAuthTab('login');
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  authTab === 'login' ? 'bg-navy-800 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Login Akun
              </button>
              {showFirstRunClaim && (
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setAuthTab('claim-admin');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    authTab === 'claim-admin' ? 'bg-gold-500 text-navy-900' : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Klaim Admin Awal
                </button>
              )}
              {showEnvPasscode && (
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    setAuthTab('passcode-admin');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    authTab === 'passcode-admin' ? 'bg-navy-800 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Passcode Admin
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          {notice && (
            <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-700">
              {notice}
            </div>
          )}

          {mode === 'login' && authTab === 'login' && (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Email atau Nomor HP</label>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="nama@email.com atau 0812..."
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => onNavigate('forgot-password')}
                  className="font-semibold text-navy-700 hover:underline"
                >
                  Lupa password?
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('register')}
                  className="font-semibold text-navy-700 hover:underline"
                >
                  Daftar siswa baru
                </button>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-900 disabled:opacity-50"
              >
                {loading ? 'Memproses...' : 'Masuk ke Portal'}
              </button>
            </form>
          )}

          {mode === 'login' && authTab === 'claim-admin' && showFirstRunClaim && (
            <form onSubmit={handleClaimAdmin} className="space-y-4">
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                Belum ada akun Admin terdaftar di database. Buat akun Admin pertama untuk mengelola PPDB SMKS Global Prima Islamic School.
              </p>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Admin</label>
                <input
                  type="text"
                  required
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="Panitia PPDB Utama"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Email Admin</label>
                <input
                  type="email"
                  required
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@smkglobalprima.sch.id"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Password Admin (min. 8 karakter)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-900 disabled:opacity-50"
              >
                {loading ? 'Menyimpan...' : 'Buat Akun Admin & Masuk'}
              </button>
            </form>
          )}

          {mode === 'login' && authTab === 'passcode-admin' && showEnvPasscode && (
            <form onSubmit={handlePasscodeLogin} className="space-y-4">
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Passcode Admin (ADMIN_PASSCODE)</label>
                <input
                  type="password"
                  required
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Masukkan passcode"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-900 disabled:opacity-50"
              >
                {loading ? 'Memverifikasi...' : 'Masuk Sebagai Admin'}
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={handleRegisterSubmit} className="space-y-4">
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Lengkap Calon Siswa</label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="Sesuai akta / ijazah"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Email Aktif</label>
                <input
                  type="email"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="calonsiswa@email.com"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nomor HP / WhatsApp</label>
                <input
                  type="text"
                  required
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="081234567890"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Password (min. 8 karakter)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-900 disabled:opacity-50"
              >
                <UserPlus className="h-4 w-4" />
                {loading ? 'Mendaftarkan...' : 'Daftar & Masuk Portal'}
              </button>

              <p className="text-center text-xs text-slate-600">
                Sudah punya akun?{' '}
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="font-semibold text-navy-700 hover:underline"
                >
                  Masuk di sini
                </button>
              </p>
            </form>
          )}

          {mode === 'forgot-password' && (
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <p className="text-xs leading-relaxed text-slate-600">
                Masukkan alamat email akun yang terdaftar untuk mencatat permintaan pemulihan kata sandi.
              </p>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Email Terdaftar</label>
                <input
                  type="email"
                  required
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-navy-700 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-900 disabled:opacity-50"
              >
                {loading ? 'Mengirim...' : 'Kirim Permintaan'}
              </button>
              <p className="text-center text-xs">
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="font-semibold text-navy-700 hover:underline"
                >
                  Kembali ke halaman login
                </button>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
