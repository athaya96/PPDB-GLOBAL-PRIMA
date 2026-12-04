import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  FileCheck2,
  Layers,
  Mail,
  MapPin,
  Megaphone,
  Menu,
  Phone,
  X,
} from 'lucide-react';
import { apiFetch, formatDateOnly, formatRupiah } from '../lib/api';
import type { AuthUser, Major, PpdbPeriod, PublicRoute } from '../types';

interface PublicOverviewResponse {
  activePeriod: PpdbPeriod | null;
  majors: Major[];
  stats: {
    total_registrations: number;
    approved_count: number;
  };
  announcement: {
    is_open: boolean;
    announce_at: string | null;
  };
}

interface PublicPagesProps {
  route: Exclude<PublicRoute, 'login' | 'register' | 'forgot-password'>;
  user: AuthUser | null;
  onNavigate: (route: PublicRoute) => void;
  onOpenPortal: () => void;
  onOpenSelection?: () => void;
}

const SCHOOL_NAME = 'SMKS Global Prima Islamic School';

const sanitizePeriodName = (name?: string | null): string => {
  if (!name) return 'Gelombang 1';
  return name.replace(/\s*\(Placeholder\)/gi, '').trim() || 'Gelombang 1';
};

const MajorSymbol: React.FC<{ code?: string; name?: string; className?: string }> = ({
  code = '',
  name = '',
  className = 'h-10 w-10',
}) => {
  const key = `${code} ${name}`.toLowerCase();

  // TSM / TKS (Teknik Sepeda Motor): Motor dan gear
  if (key.includes('tsm') || key.includes('tks') || key.includes('motor')) {
    return (
      <svg
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        {/* Gear */}
        <circle cx="35" cy="13" r="4.5" />
        <path d="M35 6.5V8.5M35 17.5V19.5M28.5 13H30.5M39.5 13H41.5M30.4 8.4L31.8 9.8M38.2 16.2L39.6 17.6M39.6 8.4L38.2 9.8M31.8 16.2L30.4 17.6" />
        {/* Motorcycle */}
        <circle cx="12" cy="34" r="6" />
        <circle cx="34" cy="34" r="6" />
        <path d="M12 34L19 24H27L34 34" />
        <path d="M24 19H28L31 24" />
        <path d="M15 22H21" />
        <path d="M18 29H26V34H18Z" />
      </svg>
    );
  }

  // TKJ (Komputer & Jaringan): Layar Komputer
  if (key.includes('tkj') || key.includes('komputer') || key.includes('jaringan')) {
    return (
      <svg
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <rect x="6" y="8" width="36" height="24" rx="3" />
        <path d="M11 14H24" />
        <path d="M11 19H20" />
        <path d="M11 24H17" />
        <circle cx="32" cy="19" r="3" />
        <path d="M24 32V39" />
        <path d="M15 39H33" />
      </svg>
    );
  }

  // AK (Akutansi / Akuntansi): Neraca / Pembukuan
  if (key.includes('ak') || key.includes('akutansi') || key.includes('akuntansi')) {
    return (
      <svg
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        {/* Neraca */}
        <path d="M24 7V31" />
        <path d="M10 13H38" />
        <path d="M10 13L6.5 22H13.5L10 13Z" />
        <path d="M38 13L34.5 22H41.5L38 13Z" />
        {/* Pembukuan */}
        <rect x="12" y="31" width="24" height="9" rx="1.5" />
        <path d="M24 31V40" />
        <path d="M16 35.5H20M28 35.5H32" />
      </svg>
    );
  }

  return <Layers className={className} aria-hidden="true" />;
};

const FAQ_ITEMS = [
  {
    q: `Bagaimana alur pendaftaran PPDB ${SCHOOL_NAME} secara online?`,
    a: 'Buat akun pendaftar, lengkapi formulir 5 langkah (Data Diri, Data Orang Tua/Wali, Pemilihan Jurusan, Unggah 4 Berkas Wajib, Review & Kirim), tunggu verifikasi admin, selesaikan pembayaran Virtual Account, unduh Bukti Pendaftaran PNG/JPG, lalu ikuti jadwal tes offline hingga pengumuman kelulusan.',
  },
  {
    q: 'Dokumen apa saja yang wajib diunggah pada formulir pendaftaran?',
    a: 'Calon siswa wajib mengunggah Kartu Keluarga (KK), Akta Kelahiran, Ijazah atau Surat Keterangan Lulus (SKL), dan Pas Foto terbaru (maksimal 3 MB per berkas dalam format PDF, JPG, atau PNG; khusus Pas Foto harus JPG/PNG).',
  },
  {
    q: 'Kapan Virtual Account pembayaran dan Bukti Pendaftaran bisa diakses?',
    a: 'Nomor Virtual Account baru dapat dibuat setelah formulir pendaftaran dinyatakan Disetujui (Approved) oleh panitia PPDB. Kartu Bukti Pendaftaran otomatis terbit segera setelah status pembayaran tercatat Lunas.',
  },
  {
    q: 'Bagaimana cara melihat jadwal tes offline dan pengumuman hasil seleksi?',
    a: 'Keduanya dapat dipantau langsung melalui Portal Pendaftar pada menu Informasi Tes Offline dan menu Hasil Seleksi. Hasil seleksi hanya ditampilkan setelah panitia mempublikasikan pengumuman dan waktu rilis telah tercapai.',
  },
];

export const PublicPages: React.FC<PublicPagesProps> = ({
  route,
  user,
  onNavigate,
  onOpenPortal,
  onOpenSelection,
}) => {
  const [overview, setOverview] = useState<PublicOverviewResponse | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  useEffect(() => {
    apiFetch<PublicOverviewResponse>('/api/public/overview')
      .then(setOverview)
      .catch(() => {
        // fallback handled gracefully
      });
  }, []);

  const period = overview?.activePeriod;
  const majors = overview?.majors || [];

  const navItems: Array<{ id: Exclude<PublicRoute, 'login' | 'register' | 'forgot-password'>; label: string }> = [
    { id: 'home', label: 'Beranda' },
    { id: 'info', label: 'Info PPDB' },
    { id: 'majors', label: 'Jurusan' },
    { id: 'fees', label: 'Biaya' },
    { id: 'faq', label: 'FAQ' },
  ];

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-slate-50 text-slate-900">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-5 sm:px-6 sm:py-4 md:gap-8">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex min-w-0 items-center gap-2 text-left sm:shrink-0 sm:gap-2.5"
          >
            <img
              src="/assets/aistudio/905321252_1490085959884777_3565320877332388429_n_1933f40f.jpg"
              alt={`Logo ${SCHOOL_NAME}`}
              className="h-8 w-8 shrink-0 rounded-full bg-white object-cover sm:h-10 sm:w-10"
            />
            <span className="truncate font-sans text-[13px] leading-tight font-bold tracking-tight text-navy-900 sm:text-base lg:text-[18px] lg:leading-6">
              {SCHOOL_NAME}
            </span>
          </button>

          <nav className="hidden items-center gap-5 lg:gap-7 md:flex" aria-label="Navigasi Utama">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`whitespace-nowrap shrink-0 text-sm font-semibold transition-colors ${
                  route === item.id
                    ? 'text-navy-900 underline decoration-gold-500 decoration-2 underline-offset-8'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
            {user ? (
              <button
                type="button"
                onClick={onOpenPortal}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-navy-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy-900 sm:gap-2 sm:px-4 sm:py-2 sm:text-sm"
              >
                Buka Portal
                <ArrowRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('login')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-navy-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-navy-900 sm:gap-2 sm:px-4 sm:py-2 sm:text-sm"
              >
                Masuk / Daftar
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 sm:p-2 md:hidden"
              aria-label="Menu navigasi"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-slate-200 bg-white px-4 py-3 md:hidden">
            <div className="flex flex-col gap-2">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onNavigate(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`rounded-lg px-3 py-2 text-left text-sm font-semibold ${
                    route === item.id ? 'bg-navy-50 text-navy-900' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1">
        {route === 'home' && (
          <>
            {/* Editorial Hero Section with School Building Visual */}
            <section className="relative overflow-hidden border-b border-slate-200 bg-navy-900 text-white">
              <img
                src="/assets/aistudio/Desain_Tanpa_Judul__2__cfeb4c29.png"
                alt={`Gedung ${SCHOOL_NAME}`}
                referrerPolicy="no-referrer"
                className="absolute inset-0 h-full w-full object-cover object-center lg:object-right"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-r from-navy-900/95 via-navy-900/75 to-navy-900/25"
              />

              <div className="relative z-10 mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
                <div className="max-w-2xl">
                  <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-gold-400 uppercase">
                    Portal PPDB Resmi · Tahun Ajaran {period?.academic_year || '2026/2027'}
                  </p>
                  <h1 className="mt-4 text-[32px] leading-[1.15] font-bold tracking-tight text-white sm:text-[42px] lg:text-[46px]">
                    Penerimaan Peserta Didik Baru {SCHOOL_NAME}
                  </h1>
                  <p className="mt-5 max-w-xl text-[15px] leading-relaxed font-normal text-slate-100 sm:text-base">
                    Menghasilkan lulusan yang religius, berwawasan IMTAQ dan IPTEK, terampil, serta siap bersaing di dunia kerja.
                  </p>

                  <div className="mt-8 flex flex-wrap items-center gap-4">
                    {user ? (
                      <button
                        type="button"
                        onClick={onOpenPortal}
                        className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-gold-500 px-6 py-3 text-sm font-bold text-navy-900 hover:bg-gold-400"
                      >
                        Lanjutkan ke Portal Saya
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onNavigate('register')}
                          className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-gold-500 px-6 py-3 text-sm font-bold text-navy-900 hover:bg-gold-400"
                        >
                          Daftar Calon Siswa
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate('login')}
                          className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-[#fdfeff] bg-[#0f294d]/90 px-6 py-3 text-sm font-semibold text-[#ffffff] hover:bg-white/15"
                        >
                          Masuk Akun
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Separated Selection Announcement Banner */}
            {overview?.announcement.is_open && (
              <section className="border-b border-slate-200 bg-white">
                <div className="mx-auto max-w-6xl px-4 py-4 sm:px-6">
                  <div className="relative overflow-hidden rounded-xl border border-amber-200/80 bg-gradient-to-r from-[#fff8e7] via-[#fffdf8] to-[#fff7e2] px-4 py-3.5 shadow-sm sm:px-6 sm:py-4">
                    {/* Decorative Left Golden Wave & Right Islamic Mosque Silhouette + Bottom Ribbon */}
                    <svg
                      viewBox="0 0 1200 220"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 h-full w-full"
                    >
                      <defs>
                        <linearGradient id="annWaveGold" x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0%" stopColor="#fbc740" />
                          <stop offset="100%" stopColor="#f3a818" />
                        </linearGradient>
                        <linearGradient id="annWaveNavy" x1="0" y1="0" x2="1" y2="0">
                          <stop offset="0%" stopColor="#132e63" />
                          <stop offset="100%" stopColor="#0b1f48" />
                        </linearGradient>
                      </defs>

                      {/* Left warm golden curve behind cap */}
                      <path
                        d="M 0,18 Q 130,36 265,220 L 0,220 Z"
                        fill="url(#annWaveGold)"
                        opacity="0.95"
                      />
                      <path
                        d="M 0,130 Q 110,145 190,220 L 0,220 Z"
                        fill="#e7decb"
                        opacity="0.45"
                      />

                      {/* Soft right mosque & geometric silhouette */}
                      <g fill="#efe4c9" opacity="0.55">
                        {/* Subtle Islamic star motif */}
                        <polygon points="755,34 764,52 784,52 770,66 776,86 755,75 734,86 740,66 726,52 746,52" />
                        {/* Left minaret */}
                        <rect x="892" y="72" width="12" height="148" />
                        <path d="M 889,72 Q 898,52 907,72 Z" />
                        <rect x="897" y="42" width="2" height="12" />
                        {/* Central mosque dome & body */}
                        <path d="M 940,126 C 940,76 985,56 1005,40 C 1025,56 1070,76 1070,126 Z" />
                        <rect x="1004" y="22" width="2" height="20" />
                        <circle cx="1005" cy="20" r="3.5" />
                        <rect x="928" y="126" width="154" height="94" />
                        {/* Right dome & minaret */}
                        <path d="M 1066,136 C 1066,104 1094,90 1104,80 C 1114,90 1142,104 1142,136 Z" />
                        <rect x="1146" y="78" width="11" height="142" />
                        <path d="M 1143,78 Q 1151.5,58 1160,78 Z" />
                      </g>

                      {/* Bottom-right gold & navy ribbon swooshes */}
                      <path
                        d="M 790,220 Q 1000,192 1200,146 L 1200,220 Z"
                        fill="url(#annWaveGold)"
                      />
                      <path
                        d="M 920,220 Q 1070,198 1200,164 L 1200,220 Z"
                        fill="url(#annWaveNavy)"
                      />
                    </svg>

                    <div className="relative z-10 flex flex-col items-start gap-3.5 md:flex-row md:items-center md:justify-between md:gap-5">
                      {/* Left Graduation Cap & Rolled Diploma Illustration */}
                      <div className="relative flex shrink-0 items-center justify-center">
                        <svg
                          viewBox="0 0 190 135"
                          className="h-16 w-24 drop-shadow-sm sm:h-20 sm:w-32"
                          aria-hidden="true"
                        >
                          <defs>
                            <linearGradient id="annCapTop" x1="0" y1="0" x2="1" y2="1">
                              <stop offset="0%" stopColor="#264785" />
                              <stop offset="100%" stopColor="#0f234c" />
                            </linearGradient>
                            <linearGradient id="annCapCrown" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#163266" />
                              <stop offset="100%" stopColor="#0b1a3a" />
                            </linearGradient>
                            <linearGradient id="annTassel" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#ffd154" />
                              <stop offset="100%" stopColor="#e59709" />
                            </linearGradient>
                            <linearGradient id="annScrollBody" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#fffaf2" />
                              <stop offset="65%" stopColor="#efe2cf" />
                              <stop offset="100%" stopColor="#d9c6ab" />
                            </linearGradient>
                          </defs>

                          {/* Ground shadow */}
                          <ellipse cx="95" cy="122" rx="68" ry="8" fill="#5e4312" opacity="0.2" />

                          {/* Accent burst drops top-right of cap */}
                          <path d="M 140,18 L 145,6 C 146,3 151,5 150,9 L 144,20 Z" fill="#f7b422" />
                          <path d="M 152,25 L 164,17 C 167,15 170,19 167,22 L 155,29 Z" fill="#f7b422" />

                          {/* Cap Crown */}
                          <path
                            d="M 52,60 L 52,92 C 52,102 128,102 128,92 L 128,60 Z"
                            fill="url(#annCapCrown)"
                          />

                          {/* Mortarboard Top */}
                          <polygon
                            points="90,26 164,52 90,78 16,52"
                            fill="url(#annCapTop)"
                            stroke="#355ca3"
                            strokeWidth="1.5"
                            strokeLinejoin="round"
                          />
                          <polygon points="90,78 164,52 164,56 90,82 16,56 16,52" fill="#091736" />

                          {/* Cap Button & Golden Tassel */}
                          <ellipse cx="90" cy="51" rx="6" ry="3.5" fill="#1f3e78" stroke="#426bb5" strokeWidth="1" />
                          <path
                            d="M 90,51 L 40,67 L 36,88"
                            fill="none"
                            stroke="url(#annTassel)"
                            strokeWidth="3.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <circle cx="36" cy="89" r="3.5" fill="#e59709" />
                          <path
                            d="M 33,91 L 27,112 L 45,112 L 39,91 Z"
                            fill="url(#annTassel)"
                          />
                          <path d="M 32,96 L 29,112 M 36,96 L 36,112 M 40,96 L 43,112" stroke="#cc7e00" strokeWidth="1" opacity="0.55" />

                          {/* Rolled Diploma Scroll */}
                          <g transform="rotate(-11 108 104)">
                            <rect x="48" y="88" width="110" height="26" rx="13" fill="url(#annScrollBody)" />
                            {/* Scroll right spiral end */}
                            <ellipse cx="152" cy="101" rx="7" ry="12.5" fill="#e5d3b9" stroke="#cbb494" strokeWidth="1" />
                            <ellipse cx="152" cy="101" rx="3.8" ry="6.8" fill="#bfa787" />
                            <ellipse cx="152" cy="101" rx="1.6" ry="3" fill="#8f7859" />
                            {/* Golden Ribbon Band & Tails */}
                            <path d="M 118,87 C 123,95 123,107 118,115 L 128,115 C 133,107 133,95 128,87 Z" fill="url(#annTassel)" />
                            <path d="M 120,113 L 111,128 L 119,125 L 125,114 Z" fill="#e59709" />
                            <path d="M 127,113 L 136,129 L 129,126 L 123,114 Z" fill="#f7be38" />
                          </g>
                        </svg>
                      </div>

                      {/* Center Copy */}
                      <div className="min-w-0 flex-1">
                        <div className="inline-flex items-center gap-1.5 rounded-full bg-[#fde09b] px-3 py-1 text-xs font-bold text-[#0f2957] shadow-xs">
                          <Megaphone className="h-3.5 w-3.5 shrink-0 text-[#0f2957]" aria-hidden="true" />
                          <span className="whitespace-nowrap">Pengumuman Hasil Seleksi</span>
                        </div>
                        <p className="mt-1.5 text-sm leading-snug text-[#0f2957] sm:text-base">
                          <strong className="font-bold">Dibuka:</strong> Silakan Masuk ke Portal{' '}
                          <strong className="font-bold">Pendaftar</strong> untuk{' '}
                          <strong className="font-bold">Melihat Status Kelulusan Anda.</strong>
                        </p>
                      </div>

                      {/* Right Action Button + Decorative Sparks */}
                      <div className="relative flex shrink-0 items-center">
                        <svg
                          viewBox="0 0 28 28"
                          className="pointer-events-none absolute -top-3 -right-2.5 hidden h-5 w-5 sm:block"
                          aria-hidden="true"
                        >
                          <path d="M 4,14 L 10,3 M 10,18 L 21,10 M 14,23 L 24,20" stroke="#f5b82e" strokeWidth="2.5" strokeLinecap="round" />
                        </svg>
                        <button
                          type="button"
                          onClick={onOpenSelection ?? onOpenPortal}
                          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-[#0f2957] px-5 py-2 text-xs font-bold text-white shadow-sm transition-colors hover:bg-[#173a78] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f2957] sm:text-sm"
                        >
                          <span>Lihat Hasil</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Separated Active Period Row */}
            <section className="border-b border-slate-200 bg-white">
              <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
                <div className="rounded-xl border border-slate-200 bg-navy-900 p-6 text-white">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/15 pb-4">
                    <div>
                      <p className="text-xs font-semibold tracking-wider text-gold-400 uppercase">Gelombang Aktif</p>
                      <h2 className="mt-1 text-xl font-bold text-white sm:text-2xl">
                        {period ? sanitizePeriodName(period.name) : 'Gelombang 1'}
                      </h2>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-medium text-slate-300 sm:text-sm">
                        Tahun Ajaran {period?.academic_year || '2026/2027'}
                      </span>
                      <img
                        src="/assets/aistudio/905321252_1490085959884777_3565320877332388429_n_1933f40f.jpg"
                        alt={`Logo ${SCHOOL_NAME}`}
                        className="h-11 w-11 shrink-0 rounded-full bg-white object-cover"
                      />
                    </div>
                  </div>

                  <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-lg border border-white/10 bg-navy-800/70 px-4 py-3.5">
                      <dt className="text-xs font-medium text-slate-300">Periode Pendaftaran</dt>
                      <dd className="mt-1.5 tabular-nums font-semibold text-white">
                        {period ? `${formatDateOnly(period.start_date)} – ${formatDateOnly(period.end_date)}` : '—'}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-navy-800/70 px-4 py-3.5">
                      <dt className="text-xs font-medium text-slate-300">Biaya Pendaftaran</dt>
                      <dd className="mt-1.5 tabular-nums text-base font-bold text-gold-400">
                        {period ? formatRupiah(period.registration_fee) : 'Rp 0'}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-navy-800/70 px-4 py-3.5">
                      <dt className="text-xs font-medium text-slate-300">Jurusan Tersedia</dt>
                      <dd className="mt-1.5 tabular-nums font-semibold text-white">
                        {majors.length} Program Keahlian
                      </dd>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-navy-800/70 px-4 py-3.5">
                      <dt className="text-xs font-medium text-slate-300">Pendaftar Tercatat</dt>
                      <dd className="mt-1.5 tabular-nums font-semibold text-white">
                        {overview?.stats.total_registrations ?? 0} Calon Siswa
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>
            </section>

            {/* 4-Step Flow Overview */}
            <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
              <div className="max-w-2xl">
                <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">Alur Seleksi Terstruktur</p>
                <h2 className="mt-2 text-[24px] leading-[1.25] font-bold tracking-tight text-slate-800 sm:text-[28px]">
                  Empat Tahap Pendaftaran Hingga Kelulusan
                </h2>
              </div>

              <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  {
                    step: '01',
                    title: 'Isi Formulir & Berkas',
                    desc: 'Lengkapi data diri, orang tua, jurusan pilihan, dan unggah 4 dokumen wajib ke penyimpanan privat.',
                    Icon: FileCheck2,
                  },
                  {
                    step: '02',
                    title: 'Verifikasi Panitia',
                    desc: 'Tim verifikator memeriksa keabsahan berkas dan memberikan persetujuan atau catatan revisi.',
                    Icon: CheckCircle2,
                  },
                  {
                    step: '03',
                    title: 'Pembayaran VA & Kartu',
                    desc: 'Bayar tagihan melalui Virtual Account resmi. Kartu Bukti PNG/JPG terbit otomatis setelah lunas.',
                    Icon: CreditCard,
                  },
                  {
                    step: '04',
                    title: 'Tes Offline & Hasil',
                    desc: 'Ikuti sesi tes terjadwal di sekolah dan pantau pengumuman kelulusan langsung di portal Anda.',
                    Icon: Calendar,
                  },
                ].map(({ step, title, desc, Icon }) => (
                  <div key={step} className="rounded-xl border border-slate-200 bg-[#dffffd] p-6">
                    <div className="flex items-center justify-between">
                      <span className="tabular-nums text-[13px] font-semibold text-navy-700">{step}</span>
                      <Icon className="h-5 w-5 text-navy-800" />
                    </div>
                    <h3 className="mt-4 text-lg font-semibold text-slate-800">{title}</h3>
                    <p className="mt-2 text-[14px] leading-relaxed font-normal text-slate-600">{desc}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Quick Major Preview */}
            <section className="border-t border-slate-200 bg-white">
              <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">Program Keahlian</p>
                    <h2 className="mt-2 text-[24px] leading-[1.25] font-bold tracking-tight text-slate-800 sm:text-[28px]">
                      Pilihan Jurusan Aktif
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('majors')}
                    className="inline-flex items-center gap-1.5 text-sm font-semibold text-navy-800 hover:underline"
                  >
                    Lihat semua jurusan
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>

                <div className="mt-8 grid gap-6 md:grid-cols-3">
                  {majors.map((m, idx) => (
                    <div
                      key={m.id}
                      className={`flex flex-col rounded-xl border border-slate-200 p-6 ${
                        idx < 3 ? 'bg-[#eab308]' : 'bg-slate-50/70'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[13px] font-medium text-slate-700">
                        <span className="font-semibold text-navy-900">{m.code}</span>
                        <span className="tabular-nums">Kuota: {m.quota} kursi</span>
                      </div>

                      <h3 className="mt-4 flex items-center justify-center text-center text-lg leading-snug sm:text-[20px] font-semibold text-slate-900 md:min-h-[3.5rem]">
                        {m.name}
                      </h3>

                      {/* Logo/Simbol Jurusan centered between <h3> and <p> */}
                      <div className="mx-auto my-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-navy-900 text-gold-400 shadow-xs">
                        <MajorSymbol code={m.code} name={m.name} className="h-10 w-10" />
                      </div>

                      <p className="text-center text-[14px] leading-relaxed font-normal text-slate-900">
                        {m.description || 'Deskripsi program keahlian dapat diperbarui oleh Admin di Pengaturan PPDB.'}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </>
        )}

        {route === 'info' && (
          <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
            <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">Informasi PPDB</p>
            <h1 className="mt-2 text-[28px] leading-[1.2] font-bold tracking-tight text-slate-800 sm:text-[34px]">
              Jadwal, Ketentuan & Persyaratan Pendaftaran
            </h1>
            <p className="mt-3 max-w-2xl text-[15px] leading-relaxed font-normal text-slate-600 sm:text-base">
              Informasi lengkap mengenai gelombang pendaftaran aktif, persyaratan dokumen, dan tata cara seleksi {SCHOOL_NAME}.
            </p>

            <div className="mt-8 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center gap-2.5 border-b border-slate-200 pb-4">
                <BookOpen className="h-5 w-5 text-navy-800" />
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Gelombang Pendaftaran Aktif</h2>
              </div>
              {period ? (
                <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-slate-500">Nama Gelombang</dt>
                    <dd className="mt-1 font-semibold text-slate-900">{sanitizePeriodName(period.name)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Tahun Ajaran</dt>
                    <dd className="mt-1 font-semibold text-slate-900">{period.academic_year}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Tanggal Buka – Tutup</dt>
                    <dd className="mt-1 tabular-nums font-semibold text-slate-900">
                      {formatDateOnly(period.start_date)} s/d {formatDateOnly(period.end_date)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Biaya Pendaftaran</dt>
                    <dd className="mt-1 tabular-nums font-mono font-bold text-navy-900">
                      {formatRupiah(period.registration_fee)}
                    </dd>
                  </div>
                  {period.description && (
                    <div className="sm:col-span-2">
                      <dt className="text-slate-500">Keterangan</dt>
                      <dd className="mt-1 text-slate-700">{period.description}</dd>
                    </div>
                  )}
                </dl>
              ) : (
                <p className="mt-4 text-sm text-slate-600">Belum ada gelombang PPDB aktif.</p>
              )}
            </div>

            <div className="mt-6 rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="text-lg font-bold text-slate-900">Persyaratan Dokumen Wajib</h2>
              <ul className="mt-4 space-y-3 text-sm text-slate-700">
                <li>1. Scan / Foto Kartu Keluarga (KK) asli — format PDF/JPG/PNG maksimal 3 MB.</li>
                <li>2. Scan / Foto Akta Kelahiran calon siswa — format PDF/JPG/PNG maksimal 3 MB.</li>
                <li>3. Scan / Foto Ijazah SMP/MTs atau Surat Keterangan Lulus (SKL) — format PDF/JPG/PNG maksimal 3 MB.</li>
                <li>4. Pas Foto terbaru calon siswa (JPG atau PNG, latar rapi) — ditampilkan pada Kartu Bukti Pendaftaran.</li>
              </ul>
            </div>
          </section>
        )}

        {route === 'majors' && (
          <section className="mx-auto max-w-5xl px-4 py-14 sm:px-6">
            <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">Kompetensi Keahlian</p>
            <h1 className="mt-2 text-[28px] leading-[1.2] font-bold tracking-tight text-slate-800 sm:text-[34px]">
              Daftar Jurusan {SCHOOL_NAME}
            </h1>
            <p className="mt-3 max-w-2xl text-[15px] leading-relaxed font-normal text-slate-600 sm:text-base">
              Data jurusan dan kuota daya tampung dikelola langsung melalui Pengaturan PPDB oleh panitia sekolah.
            </p>

            <div className="mt-8 grid gap-6 md:grid-cols-2">
              {majors.map((major) => (
                <div key={major.id} className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <span className="text-[13px] font-semibold text-navy-800">{major.code}</span>
                    <span className="tabular-nums text-[13px] font-medium text-slate-600">
                      Kuota: {major.quota} Siswa
                    </span>
                  </div>
                  <div className="mt-4 flex items-start gap-3.5">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-gold-400">
                      <MajorSymbol code={major.code} name={major.name} className="h-6 w-6" />
                    </div>
                    <div>
                      <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">{major.name}</h2>
                      <p className="mt-2 text-[14px] leading-relaxed font-normal text-slate-600">
                        {major.description || 'Deskripsi jurusan belum dilengkapi.'}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {route === 'fees' && (
          <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
            <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">Rincian Biaya</p>
            <h1 className="mt-2 text-[28px] leading-[1.2] font-bold tracking-tight text-slate-800 sm:text-[34px]">
              Informasi Biaya Pendaftaran PPDB
            </h1>
            <p className="mt-3 max-w-2xl text-[15px] leading-relaxed font-normal text-slate-600 sm:text-base">
              Pembayaran dilakukan secara cashless menggunakan Virtual Account setelah berkas pendaftaran Anda lolos verifikasi panitia.
            </p>

            <div className="mt-8 overflow-hidden rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 uppercase">
                  <tr>
                    <th className="px-6 py-3.5">Komponen</th>
                    <th className="px-6 py-3.5">Periode</th>
                    <th className="px-6 py-3.5 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="px-6 py-4 font-semibold text-slate-900">Biaya Formulir & Tes Seleksi PPDB</td>
                    <td className="px-6 py-4 text-slate-600">
                      {period ? `${sanitizePeriodName(period.name)} (${period.academic_year})` : 'Belum diatur'}
                    </td>
                    <td className="px-6 py-4 text-right tabular-nums font-mono font-bold text-navy-900">
                      {period ? formatRupiah(period.registration_fee) : 'Rp 0'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p className="mt-4 text-xs text-slate-500">
              Catatan: Nominal biaya resmi dapat diperbarui sewaktu-waktu oleh Admin pada menu Pengaturan PPDB.
            </p>
          </section>
        )}

        {route === 'faq' && (
          <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
            <p className="text-xs sm:text-[13px] font-semibold tracking-wider text-navy-700 uppercase">Pertanyaan Umum</p>
            <h1 className="mt-2 text-[28px] leading-[1.2] font-bold tracking-tight text-slate-800 sm:text-[34px]">
              Frequently Asked Questions (FAQ)
            </h1>

            <div className="mt-8 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = openFaqIdx === idx;
                return (
                  <div key={item.q} className="p-5 sm:p-6">
                    <button
                      type="button"
                      onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                      className="flex w-full items-center justify-between gap-4 text-left"
                    >
                      <span className="text-base sm:text-lg font-semibold text-slate-800">{item.q}</span>
                      <ChevronDown
                        className={`h-5 w-5 shrink-0 text-slate-500 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                      />
                    </button>
                    {isOpen && <p className="mt-3 text-sm leading-relaxed text-slate-600">{item.a}</p>}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* Full-Width Solid Footer */}
      <footer className="mt-16 border-t border-slate-800 bg-[#0f172b] text-slate-300">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <div className="grid gap-10 md:grid-cols-12">
            {/* School Identity */}
            <div className="md:col-span-5">
              <div className="flex items-center gap-3">
                <img
                  src="/assets/aistudio/905321252_1490085959884777_3565320877332388429_n_1933f40f.jpg"
                  alt={`Logo ${SCHOOL_NAME}`}
                  className="h-11 w-11 shrink-0 rounded-full bg-white object-cover"
                />
                <div>
                  <p className="text-base font-bold tracking-tight text-white">{SCHOOL_NAME}</p>
                  <p className="text-xs text-slate-400">Portal Penerimaan Peserta Didik Baru</p>
                </div>
              </div>
            </div>

            {/* Pusat Informasi */}
            <div className="md:col-span-4">
              <h2 className="text-sm font-bold tracking-wider text-gold-400 uppercase">Pusat Informasi</h2>
              <ul className="mt-4 space-y-3 text-sm text-slate-200">
                <li className="flex items-start gap-2.5">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gold-400" aria-hidden="true" />
                  <span>Alamat : Jl. Lingkar Utara Raya, Kel. Perwira, Bekasi Utara</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <Phone className="h-4 w-4 shrink-0 text-gold-400" aria-hidden="true" />
                  <a href="tel:085952874984" className="tabular-nums hover:text-white hover:underline">
                    Tata Usaha 0859-5287-4984
                  </a>
                </li>
                <li className="flex items-center gap-2.5">
                  <Mail className="h-4 w-4 shrink-0 text-gold-400" aria-hidden="true" />
                  <a href="mailto:admin@sekolahglobalprima.com" className="hover:text-white hover:underline">
                    admin@sekolahglobalprima.com
                  </a>
                </li>
              </ul>
            </div>

            {/* Sosial Media */}
            <div className="md:col-span-3">
              <h2 className="text-sm font-bold tracking-wider text-gold-400 uppercase">Sosial Media</h2>
              <div className="mt-4 flex flex-wrap gap-3 md:flex-col">
                <a
                  href="https://www.youtube.com/@smkglobalprimaislamicschoo7796"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="YouTube SMKS Global Prima Islamic School"
                  className="inline-flex items-center gap-2.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2.5 text-sm font-medium text-white transition-colors hover:border-gold-400/60 hover:bg-white/10"
                >
                  <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 fill-current text-red-500" aria-hidden="true">
                    <path d="M23.498 6.186a2.994 2.994 0 0 0-2.108-2.12C19.53 3.56 12 3.56 12 3.56s-7.53 0-9.39.506A2.994 2.994 0 0 0 .502 6.186C0 8.057 0 12 0 12s0 3.943.502 5.814a2.994 2.994 0 0 0 2.108 2.12C4.47 20.44 12 20.44 12 20.44s7.53 0 9.39-.506a2.994 2.994 0 0 0 2.108-2.12C24 15.943 24 12 24 12s0-3.943-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z" />
                  </svg>
                  <span>YouTube</span>
                </a>

                <a
                  href="https://www.tiktok.com/@smkgpisofficial"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="TikTok SMKS Global Prima Islamic School"
                  className="inline-flex items-center gap-2.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2.5 text-sm font-medium text-white transition-colors hover:border-gold-400/60 hover:bg-white/10"
                >
                  <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 fill-current text-white" aria-hidden="true">
                    <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15.2a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.81a8.23 8.23 0 0 0 4.77 1.52V6.88a4.84 4.84 0 0 1-1.01-.19Z" />
                  </svg>
                  <span>TikTok</span>
                </a>

                <a
                  href="https://www.instagram.com/smkgpis/"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Instagram SMKS Global Prima Islamic School"
                  className="inline-flex items-center gap-2.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2.5 text-sm font-medium text-white transition-colors hover:border-gold-400/60 hover:bg-white/10"
                >
                  <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 fill-current text-pink-400" aria-hidden="true">
                    <path d="M7.75 2h8.5A5.75 5.75 0 0 1 22 7.75v8.5A5.75 5.75 0 0 1 16.25 22h-8.5A5.75 5.75 0 0 1 2 16.25v-8.5A5.75 5.75 0 0 1 7.75 2Zm0 1.8A3.95 3.95 0 0 0 3.8 7.75v8.5a3.95 3.95 0 0 0 3.95 3.95h8.5a3.95 3.95 0 0 0 3.95-3.95v-8.5a3.95 3.95 0 0 0-3.95-3.95h-8.5Zm9.65 1.45a1.15 1.15 0 1 1 0 2.3 1.15 1.15 0 0 1 0-2.3ZM12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 1.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z" />
                  </svg>
                  <span>Instagram</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
};
