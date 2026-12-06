import React, { useCallback, useEffect, useState } from 'react';
import {
  Award,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  CreditCard,
  Download,
  Edit3,
  Eye,
  FileBadge2,
  FileSpreadsheet,
  KeyRound,
  LayoutDashboard,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch, formatDateOnly, formatDateTime, formatRupiah } from '../lib/api';
import type {
  AdminRoute,
  AuthUser,
  ExamSchedule,
  Major,
  ParentData,
  Payment,
  PaymentLog,
  PpdbPeriod,
  Registration,
  StudentData,
  StudentDocument,
  VerificationLog,
} from '../types';
import { DashboardLayout, type SidebarNavItem } from './DashboardLayout';
import { PrivateDocViewer } from './PrivateDocViewer';
import { ReceiptCanvas, type ReceiptCardData } from './ReceiptCanvas';
import { StatusBadge } from './StatusBadge';

function toLocalDateTimeInput(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(dateStr)) {
    return dateStr.slice(0, 16);
  }
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface AdminPortalProps {
  user: AuthUser;
  route: AdminRoute;
  onSelectRoute: (route: AdminRoute) => void;
  onGoPublic: () => void;
  onLogout: () => void;
  onUserUpdated?: (user: AuthUser) => void;
}

interface AdminDashboardData {
  activePeriod: PpdbPeriod | null;
  stats: {
    total: number;
    draft: number;
    pending_review: number;
    revision: number;
    approved: number;
    rejected: number;
    paid_count: number;
    paid_amount: number;
    pending_payment_count: number;
    receipt_count: number;
    exam_scheduled_count: number;
  };
  majorBreakdown: Array<{
    id: number;
    code: string;
    name: string;
    quota: number;
    total_applicants: number;
    approved_applicants: number;
  }>;
  monthlyTrend: Array<{ month: string; total: number }>;
  recentRegistrations: Registration[];
}

interface RegistrationDetailData {
  registration: Registration & { user_name: string };
  studentData: StudentData | null;
  parentData: ParentData | null;
  documents: StudentDocument[];
  verifications: VerificationLog[];
  payments: Payment[];
}

interface GraduationPreview {
  token: string;
  file_name: string;
  ppdb_period_id: number;
  total_rows: number;
  valid_rows: Array<{
    row_number: number;
    registration_id: number;
    registration_number: string;
    student_name: string;
    major_name: string;
    result_status: 'passed' | 'failed' | 'pending';
    status_label: string;
    note: string | null;
  }>;
  invalid_rows: Array<{
    row_number: number;
    registration_number: string;
    student_name: string;
    major: string;
    status_raw: string;
    note: string;
    error_message: string;
  }>;
}

interface GraduationResultRow {
  id: number;
  registration_id: number;
  registration_code: string;
  student_name: string;
  major_name: string;
  major_code: string;
  result_status: 'passed' | 'failed' | 'pending';
  announcement_note: string | null;
  updater_name: string | null;
  updated_at: string;
  logs: Array<{
    id: number;
    previous_status: string | null;
    new_status: string;
    change_source: string;
    actor_name: string;
    changed_at: string;
  }>;
}

interface AdminAccountItem {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: 'admin';
  admin_level: 'super_admin' | 'staff_admin';
  is_active: number;
  created_at: string;
  updated_at: string;
}

export const AdminPortal: React.FC<AdminPortalProps> = ({
  user,
  route,
  onSelectRoute,
  onGoPublic,
  onLogout,
  onUserUpdated,
}) => {
  const isMainAdmin = user.admin_level === 'super_admin';
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ id: number; title: string; mimeType: string } | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptCardData | null>(null);

  // Dashboard
  const [dash, setDash] = useState<AdminDashboardData | null>(null);

  // Registrations & Verification
  const [regList, setRegList] = useState<Registration[]>([]);
  const [regMajors, setRegMajors] = useState<Major[]>([]);
  const [regPeriods, setRegPeriods] = useState<PpdbPeriod[]>([]);
  const [regSearch, setRegSearch] = useState('');
  const [regStatusFilter, setRegStatusFilter] = useState('');
  const [regMajorFilter, setRegMajorFilter] = useState('');
  const [regPage, setRegPage] = useState(1);
  const [regPageSize, setRegPageSize] = useState<10 | 30 | 50 | 100>(10);
  const [selectedRegId, setSelectedRegId] = useState<number | null>(null);
  const [regDetail, setRegDetail] = useState<RegistrationDetailData | null>(null);
  const [verifyDecision, setVerifyDecision] = useState<'under_review' | 'revision' | 'approved' | 'rejected'>('approved');
  const [verifyNotes, setVerifyNotes] = useState('');
  const [docEdits, setDocEdits] = useState<Record<number, { status: string; admin_note: string }>>({});

  // Payments
  const [paymentsData, setPaymentsData] = useState<{
    payments: Payment[];
    logs: PaymentLog[];
    midtrans?: { configured: boolean; isProduction: boolean };
  } | null>(null);
  const [syncingPaymentId, setSyncingPaymentId] = useState<number | null>(null);

  // Receipts
  const [receiptsList, setReceiptsList] = useState<Array<Record<string, unknown>>>([]);

  // Exams
  const [examsData, setExamsData] = useState<{
    periods: PpdbPeriod[];
    majors: Major[];
    schedules: ExamSchedule[];
    eligibleUnassigned: Array<{
      registration_id: number;
      registration_code: string;
      major_id?: number | null;
      major_code?: string | null;
      student_name: string;
      major_name: string | null;
      receipt_number: string;
    }>;
  } | null>(null);
  const [examForm, setExamForm] = useState({
    ppdb_period_id: 0,
    title: '',
    exam_date: '',
    start_time: '08:00',
    end_time: '10:30',
    location: '',
    capacity: 30,
    notes: '',
  });
  const [editingExamId, setEditingExamId] = useState<number | null>(null);
  const [assignTargetScheduleId, setAssignTargetScheduleId] = useState<number | null>(null);
  const [selectedAssignIds, setSelectedAssignIds] = useState<number[]>([]);
  const [assignSearch, setAssignSearch] = useState('');
  const [assignMajorFilter, setAssignMajorFilter] = useState('');

  // Graduation (Fase 11)
  const [gradPeriodId, setGradPeriodId] = useState<number>(0);
  const [gradMajorFilter, setGradMajorFilter] = useState<string>('');
  const [gradStatusFilter, setGradStatusFilter] = useState<string>('');
  const [gradSearch, setGradSearch] = useState('');
  const [gradOverview, setGradOverview] = useState<{
    periods: PpdbPeriod[];
    imports: Array<{
      id: number;
      file_name: string;
      admin_name: string;
      total_rows: number;
      success_rows: number;
      failed_rows: number;
      import_status: string;
      imported_at: string;
      errors: Array<{ id: number; row_number: number; registration_number: string; error_message: string }>;
    }>;
  } | null>(null);
  const [gradResults, setGradResults] = useState<{
    majors: Major[];
    announcement: { status: string; announce_at: string | null; published_at: string | null; notes: string | null; updater_name?: string } | null;
    stats: { passed: number; failed: number; pending: number };
    results: GraduationResultRow[];
  } | null>(null);
  const [gradPreview, setGradPreview] = useState<GraduationPreview | null>(null);
  const [gradUploading, setGradUploading] = useState(false);
  const [annStatus, setAnnStatus] = useState<'draft' | 'published' | 'unpublished'>('draft');
  const [annDate, setAnnDate] = useState('');
  const [annNotes, setAnnNotes] = useState('');
  const [editingResult, setEditingResult] = useState<GraduationResultRow | null>(null);
  const [editResStatus, setEditResStatus] = useState<'passed' | 'failed' | 'pending'>('passed');
  const [editResNote, setEditResNote] = useState('');
  const [editResConfirm, setEditResConfirm] = useState(false);

  // Reports
  const [reportRows, setReportRows] = useState<Array<Record<string, unknown>>>([]);
  const [reportPeriods, setReportPeriods] = useState<PpdbPeriod[]>([]);
  const [reportMajors, setReportMajors] = useState<Major[]>([]);
  const [repPeriodFilter, setRepPeriodFilter] = useState('');
  const [repMajorFilter, setRepMajorFilter] = useState('');
  const [repStatusFilter, setRepStatusFilter] = useState('');

  // Settings
  const [settingsPeriods, setSettingsPeriods] = useState<PpdbPeriod[]>([]);
  const [settingsMajors, setSettingsMajors] = useState<Major[]>([]);
  const [newPeriod, setNewPeriod] = useState({
    name: '',
    academic_year: '2026/2027',
    start_date: '',
    end_date: '',
    registration_fee: 0,
    description: '',
  });
  const [editingPeriod, setEditingPeriod] = useState<PpdbPeriod | null>(null);
  const [newMajor, setNewMajor] = useState({ code: '', name: '', quota: 60, description: '' });
  const [editingMajor, setEditingMajor] = useState<Major | null>(null);

  // Kelola Admin (Main Admin only)
  const [adminsList, setAdminsList] = useState<AdminAccountItem[]>([]);
  const [newAdmin, setNewAdmin] = useState({ name: '', email: '', phone: '', password: '' });
  const [creatingAdmin, setCreatingAdmin] = useState(false);
  const [resetAdminTarget, setResetAdminTarget] = useState<AdminAccountItem | null>(null);
  const [resetAdminPassword, setResetAdminPassword] = useState('');
  const [adminActionId, setAdminActionId] = useState<number | null>(null);
  const [mainAccountForm, setMainAccountForm] = useState({
    name: user.name,
    email: user.email,
    current_password: '',
    new_password: '',
    confirm_password: '',
  });
  const [savingMainAccount, setSavingMainAccount] = useState(false);

  useEffect(() => {
    setMainAccountForm((prev) => ({
      ...prev,
      name: user.name,
      email: user.email,
    }));
  }, [user.name, user.email]);

  // Shared Delete Confirmation Modal
  const [confirmDelete, setConfirmDelete] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    busyLabel?: string;
    tone?: 'danger' | 'warning';
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmDeleteBusy, setConfirmDeleteBusy] = useState(false);

  const loadRegistrations = useCallback(async () => {
    const params = new URLSearchParams();
    if (route === 'verification-queue') {
      params.set('status', 'queue');
    } else if (regStatusFilter) {
      params.set('status', regStatusFilter);
    }
    if (regMajorFilter) params.set('major_id', regMajorFilter);
    if (regSearch.trim()) params.set('search', regSearch.trim());

    const res = await apiFetch<{ registrations: Registration[]; majors: Major[]; periods: PpdbPeriod[] }>(
      `/api/admin/registrations?${params.toString()}`
    );
    setRegList(res.registrations);
    setRegMajors(res.majors);
    setRegPeriods(res.periods);
  }, [route, regStatusFilter, regMajorFilter, regSearch]);

  useEffect(() => {
    setRegPage(1);
  }, [route, regSearch, regStatusFilter, regMajorFilter]);

  const loadGraduation = useCallback(async (periodOverride?: number) => {
    const ov = await apiFetch<NonNullable<typeof gradOverview>>('/api/admin/graduation/overview');
    setGradOverview(ov);

    const activeP =
      periodOverride ||
      gradPeriodId ||
      ov.periods.find((p) => p.is_active === 1)?.id ||
      ov.periods[0]?.id ||
      0;

    if (activeP && !gradPeriodId) setGradPeriodId(activeP);

    const qs = new URLSearchParams();
    if (activeP) qs.set('ppdb_period_id', String(activeP));
    if (gradMajorFilter) qs.set('major_id', gradMajorFilter);
    if (gradStatusFilter) qs.set('result_status', gradStatusFilter);
    if (gradSearch.trim()) qs.set('search', gradSearch.trim());

    const res = await apiFetch<{
      selectedPeriodId: number;
      majors: Major[];
      announcement: NonNullable<typeof gradResults>['announcement'];
      stats: NonNullable<typeof gradResults>['stats'];
      results: GraduationResultRow[];
    }>(`/api/admin/graduation/results?${qs.toString()}`);

    setGradResults(res);
    setAnnStatus((res.announcement?.status as 'draft' | 'published' | 'unpublished') || 'draft');
    setAnnDate(toLocalDateTimeInput(res.announcement?.announce_at));
    setAnnNotes(res.announcement?.notes || '');
  }, [gradPeriodId, gradMajorFilter, gradStatusFilter, gradSearch]);

  const loadReports = useCallback(async () => {
    const qs = new URLSearchParams();
    if (repPeriodFilter) qs.set('period_id', repPeriodFilter);
    if (repMajorFilter) qs.set('major_id', repMajorFilter);
    if (repStatusFilter) qs.set('status', repStatusFilter);
    const res = await apiFetch<{ rows: Array<Record<string, unknown>>; periods: PpdbPeriod[]; majors: Major[] }>(
      `/api/admin/reports?${qs.toString()}`
    );
    setReportRows(res.rows);
    setReportPeriods(res.periods);
    setReportMajors(res.majors);
  }, [repPeriodFilter, repMajorFilter, repStatusFilter]);

  const loadAdmins = useCallback(async () => {
    if (!isMainAdmin) return;
    const res = await apiFetch<{ admins: AdminAccountItem[] }>('/api/admin/admins');
    setAdminsList(res.admins);
  }, [isMainAdmin]);

  useEffect(() => {
    if (!isMainAdmin && (route === 'graduation' || route === 'settings' || route === 'admins')) {
      onSelectRoute('dashboard');
      return;
    }

    setFeedback(null);
    if (route === 'dashboard') {
      apiFetch<AdminDashboardData>('/api/admin/dashboard')
        .then(setDash)
        .catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'registrations' || route === 'verification-queue') {
      loadRegistrations().catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'payments') {
      apiFetch<{ payments: Payment[]; logs: PaymentLog[]; midtrans?: { configured: boolean; isProduction: boolean } }>(
        '/api/admin/payments'
      )
        .then(setPaymentsData)
        .catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'receipts') {
      apiFetch<{ receipts: Array<Record<string, unknown>> }>('/api/admin/receipts')
        .then((res) => setReceiptsList(res.receipts))
        .catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'exams') {
      apiFetch<NonNullable<typeof examsData>>('/api/admin/exams')
        .then((res) => {
          setExamsData(res);
          if (!examForm.ppdb_period_id && res.periods[0]) {
            setExamForm((prev) => ({
              ...prev,
              ppdb_period_id: res.periods.find((p) => p.is_active === 1)?.id || res.periods[0].id,
            }));
          }
        })
        .catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'graduation' && isMainAdmin) {
      loadGraduation().catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'reports') {
      loadReports().catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'settings' && isMainAdmin) {
      apiFetch<{ periods: PpdbPeriod[]; majors: Major[] }>('/api/admin/settings')
        .then((res) => {
          setSettingsPeriods(res.periods);
          setSettingsMajors(res.majors);
        })
        .catch((err) => setFeedback({ type: 'error', text: err.message }));
    } else if (route === 'admins' && isMainAdmin) {
      loadAdmins().catch((err) => setFeedback({ type: 'error', text: err.message }));
    }
  }, [route, isMainAdmin, onSelectRoute, loadRegistrations, loadGraduation, loadReports, loadAdmins]);

  const openRegDetail = async (regId: number) => {
    setSelectedRegId(regId);
    try {
      const detail = await apiFetch<RegistrationDetailData>(`/api/admin/registrations/${regId}`);
      setRegDetail(detail);
      const nextDocEdits: Record<number, { status: string; admin_note: string }> = {};
      for (const d of detail.documents) {
        nextDocEdits[d.id] = { status: d.status, admin_note: d.admin_note || '' };
      }
      setDocEdits(nextDocEdits);
      setVerifyDecision(
        (['under_review', 'revision', 'approved', 'rejected'].includes(detail.registration.status)
          ? detail.registration.status
          : 'approved') as typeof verifyDecision
      );
      setVerifyNotes('');
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat detail pendaftar.' });
    }
  };

  const navItems: SidebarNavItem[] = [
    { id: 'dashboard', label: 'Dashboard Admin', Icon: LayoutDashboard },
    { id: 'registrations', label: 'Data Pendaftar', Icon: Users },
    {
      id: 'verification-queue',
      label: 'Verifikasi Berkas',
      Icon: ClipboardCheck,
      badgeCount: dash?.stats.pending_review || 0,
    },
    { id: 'payments', label: 'Pembayaran VA', Icon: CreditCard },
    { id: 'receipts', label: 'Bukti Pendaftaran', Icon: FileBadge2 },
    { id: 'exams', label: 'Jadwal Tes Offline', Icon: CalendarDays },
    ...(isMainAdmin ? [{ id: 'graduation', label: 'Pengumuman Kelulusan', Icon: Award }] : []),
    { id: 'reports', label: 'Laporan PPDB', Icon: BarChart3 },
    ...(isMainAdmin
      ? [
          { id: 'settings', label: 'Pengaturan PPDB', Icon: Settings },
          { id: 'admins', label: 'Kelola Admin', Icon: ShieldCheck },
        ]
      : []),
  ];

  return (
    <DashboardLayout
      user={user}
      portalLabel="Portal Admin PPDB"
      navItems={navItems}
      activeRoute={route}
      onSelectRoute={(id) => {
        setSelectedRegId(null);
        setRegDetail(null);
        onSelectRoute(id as AdminRoute);
      }}
      onGoPublic={onGoPublic}
      onLogout={onLogout}
    >
      {feedback && !((route === 'registrations' || route === 'verification-queue') && selectedRegId && regDetail) && (
        <div
          className={`no-print mb-5 rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* ==================== DASHBOARD ADMIN ==================== */}
      {route === 'dashboard' && dash && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[
              { label: 'Total Pendaftar', value: dash.stats.total, sub: `Draft: ${dash.stats.draft}` },
              { label: 'Antrean Verifikasi', value: dash.stats.pending_review, sub: `Revisi: ${dash.stats.revision}` },
              { label: 'Disetujui (Approved)', value: dash.stats.approved, sub: `Ditolak: ${dash.stats.rejected}` },
              {
                label: 'Pembayaran Lunas',
                value: dash.stats.paid_count,
                sub: formatRupiah(dash.stats.paid_amount),
              },
              { label: 'Bukti Pendaftaran Terbit', value: dash.stats.receipt_count, sub: 'Siap cetak PNG/JPG' },
              { label: 'Peserta Terjadwal Tes', value: dash.stats.exam_scheduled_count, sub: 'Tes seleksi offline' },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-bold text-slate-500 uppercase">{kpi.label}</p>
                <p className="mt-2 tabular-nums font-mono text-2xl font-bold text-navy-900">{kpi.value}</p>
                <p className="mt-1 text-xs text-slate-600 tabular-nums">{kpi.sub}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Major Quota Bars */}
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="text-sm font-bold text-slate-900">Peminat vs Kuota per Jurusan</h2>
              <div className="mt-4 space-y-4">
                {dash.majorBreakdown.map((m) => {
                  const pct = m.quota > 0 ? Math.min(100, Math.round((m.total_applicants / m.quota) * 100)) : 0;
                  return (
                    <div key={m.id}>
                      <div className="flex items-center justify-between text-xs font-semibold">
                        <span className="text-slate-800">
                          <span className="font-mono text-navy-800">{m.code}</span> · {m.name}
                        </span>
                        <span className="tabular-nums text-slate-600">
                          {m.total_applicants} / {m.quota} kursi ({m.approved_applicants || 0} approved)
                        </span>
                      </div>
                      <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-navy-800" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Monthly Trend SVG Chart */}
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="text-sm font-bold text-slate-900">Tren Pendaftaran Bulanan</h2>
              {dash.monthlyTrend.length === 0 ? (
                <p className="mt-6 text-xs text-slate-500">Belum ada data pendaftaran untuk grafik tren.</p>
              ) : (
                <div className="mt-6 flex h-44 items-end gap-4 border-b border-slate-200 pb-2">
                  {dash.monthlyTrend.map((t) => {
                    const maxVal = Math.max(...dash.monthlyTrend.map((x) => x.total), 1);
                    const heightPct = Math.max(12, Math.round((t.total / maxVal) * 100));
                    return (
                      <div key={t.month} className="flex flex-1 flex-col items-center gap-2">
                        <span className="tabular-nums font-mono text-xs font-bold text-navy-900">{t.total}</span>
                        <div className="w-full max-w-[44px] rounded-t-md bg-navy-800" style={{ height: `${heightPct}%` }} />
                        <span className="font-mono text-xs text-slate-500">{t.month}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-sm font-bold text-slate-900">Aktivitas Pendaftar Terbaru</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="py-2.5 pr-4">Kode</th>
                    <th className="py-2.5 pr-4">Nama Siswa</th>
                    <th className="py-2.5 pr-4">Jurusan</th>
                    <th className="py-2.5 pr-4">Status</th>
                    <th className="py-2.5">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {dash.recentRegistrations.map((r) => (
                    <tr key={r.id}>
                      <td className="py-3 pr-4 font-mono font-semibold text-slate-800">{r.registration_code || 'DRAFT'}</td>
                      <td className="py-3 pr-4 font-semibold text-slate-900">{r.student_name}</td>
                      <td className="py-3 pr-4 text-slate-600">{r.major_name || '—'}</td>
                      <td className="py-3 pr-4">
                        <StatusBadge status={r.status} />
                      </td>
                      <td className="py-3">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRoute('registrations');
                            setTimeout(() => openRegDetail(r.id), 60);
                          }}
                          className="font-semibold text-navy-800 hover:underline"
                        >
                          Periksa
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== REGISTRATIONS & VERIFICATION QUEUE ==================== */}
      {(route === 'registrations' || route === 'verification-queue') && (
        <div className="space-y-6">
          {selectedRegId && regDetail ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRegId(null);
                    setRegDetail(null);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  ← Kembali ke Daftar Pendaftar
                </button>
                <div className="flex flex-wrap items-center gap-2.5">
                  <StatusBadge status={regDetail.registration.status} />
                  <button
                    type="button"
                    onClick={() => {
                      const studentLabel = regDetail.studentData?.full_name || regDetail.registration.user_name;
                      const regCode = regDetail.registration.registration_code || 'DRAFT';
                      setConfirmDelete({
                        title: 'Reset Data Calon Siswa?',
                        description: `Seluruh biodata, data orang tua, pilihan jurusan, dokumen unggahan, riwayat verifikasi, tagihan pembayaran, bukti pendaftaran, dan jadwal tes milik "${studentLabel}" (kode ${regCode}) akan dihapus dan dikembalikan ke status awal (Draft). Akun login calon siswa tetap dipertahankan.`,
                        confirmLabel: 'Ya, Reset Data',
                        busyLabel: 'Mereset...',
                        tone: 'warning',
                        onConfirm: async () => {
                          const res = await apiFetch<{ message: string }>(
                            `/api/admin/registrations/${regDetail.registration.id}/reset`,
                            { method: 'POST' }
                          );
                          await openRegDetail(regDetail.registration.id);
                          await loadRegistrations();
                          apiFetch<AdminDashboardData>('/api/admin/dashboard').then(setDash).catch(() => {});
                          setFeedback({ type: 'success', text: res.message });
                        },
                      });
                    }}
                    title="Reset Data Pendaftaran Siswa"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset Data
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const studentLabel = regDetail.studentData?.full_name || regDetail.registration.user_name;
                      const regCode = regDetail.registration.registration_code || 'DRAFT';
                      setConfirmDelete({
                        title: 'Hapus Akun Calon Siswa?',
                        description: `Akun "${studentLabel}" (${regDetail.registration.email || '-'}, kode ${regCode}) beserta seluruh formulir pendaftaran, dokumen, tagihan pembayaran, dan jadwal tes akan dihapus permanen. Tindakan ini tidak dapat dibatalkan.`,
                        confirmLabel: 'Ya, Hapus Akun Permanen',
                        onConfirm: async () => {
                          const res = await apiFetch<{ message: string }>(
                            `/api/admin/registrations/${regDetail.registration.id}/account`,
                            { method: 'DELETE' }
                          );
                          setSelectedRegId(null);
                          setRegDetail(null);
                          setFeedback({ type: 'success', text: res.message });
                          await loadRegistrations();
                        },
                      });
                    }}
                    title="Hapus Akun Siswa"
                    aria-label="Hapus Akun Siswa"
                    className="inline-flex shrink-0 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 p-2 text-rose-700 hover:bg-rose-100"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="text-sm font-bold text-slate-900">Biodata Calon Siswa</h3>
                  <dl className="mt-3 space-y-2 text-xs">
                    <div><span className="text-slate-500">Kode:</span> <strong className="font-mono">{regDetail.registration.registration_code || '—'}</strong></div>
                    <div><span className="text-slate-500">Nama:</span> <strong>{regDetail.studentData?.full_name || regDetail.registration.user_name}</strong></div>
                    <div><span className="text-slate-500">NIK / NISN:</span> <span className="font-mono">{regDetail.studentData?.nik || '-'} / {regDetail.studentData?.nisn || '-'}</span></div>
                    <div><span className="text-slate-500">No. Kartu Keluarga:</span> <span className="font-mono">{regDetail.studentData?.kk_number || '-'}</span></div>
                    <div><span className="text-slate-500">TTL:</span> {regDetail.studentData ? `${regDetail.studentData.birth_place}, ${regDetail.studentData.birth_date}` : '—'}</div>
                    <div><span className="text-slate-500">Asal Sekolah:</span> {regDetail.studentData?.previous_school || '—'}</div>
                    <div><span className="text-slate-500">Jurusan:</span> <strong>{regDetail.registration.major_name || '—'}</strong></div>
                    <div><span className="text-slate-500">Alamat:</span> {regDetail.studentData?.address || '—'}</div>
                  </dl>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="text-sm font-bold text-slate-900">Data Orang Tua / Wali</h3>
                  {regDetail.parentData ? (
                    <dl className="mt-3 space-y-2 text-xs">
                      <div><span className="text-slate-500">Ayah:</span> <strong>{regDetail.parentData.father_name}</strong> ({regDetail.parentData.father_occupation || '-'})</div>
                      <div><span className="text-slate-500">NIK Ayah:</span> <span className="font-mono">{regDetail.parentData.father_nik || '-'}</span></div>
                      <div><span className="text-slate-500">HP Ayah:</span> {regDetail.parentData.father_phone || '-'}</div>
                      <div><span className="text-slate-500">Ibu:</span> <strong>{regDetail.parentData.mother_name}</strong> ({regDetail.parentData.mother_occupation || '-'})</div>
                      <div><span className="text-slate-500">NIK Ibu:</span> <span className="font-mono">{regDetail.parentData.mother_nik || '-'}</span></div>
                      <div><span className="text-slate-500">HP Ibu:</span> {regDetail.parentData.mother_phone || '-'}</div>
                      <div><span className="text-slate-500">Alamat Ortu:</span> {regDetail.parentData.parent_address}</div>
                    </dl>
                  ) : (
                    <p className="mt-3 text-xs text-slate-500">Data orang tua belum diisi.</p>
                  )}
                </div>
              </div>

              {/* Documents Review */}
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h3 className="text-sm font-bold text-slate-900">Pemeriksaan Dokumen Pendaftar</h3>
                <div className="mt-4 space-y-4">
                  {regDetail.documents.length === 0 ? (
                    <p className="text-xs text-slate-500">Belum ada berkas yang diunggah.</p>
                  ) : (
                    regDetail.documents.map((doc) => {
                      const edit = docEdits[doc.id] || { status: doc.status, admin_note: doc.admin_note || '' };
                      return (
                        <div key={doc.id} className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-12 md:items-center">
                          <div className="md:col-span-4">
                            <p className="text-xs font-bold text-slate-900 uppercase">{doc.document_type.replace('_', ' ')}</p>
                            <p className="truncate text-xs text-slate-600">{doc.original_name}</p>
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewDoc({
                                  id: doc.id,
                                  title: `${doc.document_type.toUpperCase()} — ${doc.original_name}`,
                                  mimeType: doc.mime_type,
                                })
                              }
                              className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-navy-800 hover:underline"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Lihat Berkas Privat
                            </button>
                          </div>
                          <div className="md:col-span-3">
                            <label className="block text-xs font-semibold text-slate-600">Status Dokumen</label>
                            <select
                              value={edit.status}
                              onChange={(e) =>
                                setDocEdits({
                                  ...docEdits,
                                  [doc.id]: { ...edit, status: e.target.value },
                                })
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            >
                              <option value="pending">Pending</option>
                              <option value="valid">Valid</option>
                              <option value="invalid">Tidak Valid</option>
                            </select>
                          </div>
                          <div className="md:col-span-5">
                            <label className="block text-xs font-semibold text-slate-600">Catatan Dokumen (Opsional)</label>
                            <input
                              type="text"
                              value={edit.admin_note}
                              onChange={(e) =>
                                setDocEdits({
                                  ...docEdits,
                                  [doc.id]: { ...edit, admin_note: e.target.value },
                                })
                              }
                              placeholder="Misal: Foto buram, unggah ulang"
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Overall Verification Form */}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setFeedback(null);
                    try {
                      const docPayload = Object.entries(docEdits).map(([id, v]) => ({
                        id: Number(id),
                        status: v.status,
                        admin_note: v.admin_note,
                      }));
                      const res = await apiFetch<{ message: string }>(
                        `/api/admin/registrations/${regDetail.registration.id}/verify`,
                        {
                          method: 'POST',
                          body: JSON.stringify({
                            status: verifyDecision,
                            notes: verifyNotes,
                            documents: docPayload,
                          }),
                        }
                      );
                      setFeedback({ type: 'success', text: res.message });
                      await openRegDetail(regDetail.registration.id);
                      await loadRegistrations();
                    } catch (err) {
                      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan verifikasi.' });
                    }
                  }}
                  className="mt-6 space-y-4 border-t border-slate-200 pt-5"
                >
                  <h4 className="text-sm font-bold text-slate-900">Keputusan Akhir Verifikasi Pendaftar</h4>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Status Baru</label>
                      <select
                        value={verifyDecision}
                        onChange={(e) => setVerifyDecision(e.target.value as typeof verifyDecision)}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold"
                      >
                        <option value="under_review">Sedang Ditinjau (Under Review)</option>
                        <option value="revision">Perlu Revisi (Revision)</option>
                        <option value="approved">Disetujui / Siap Bayar VA (Approved)</option>
                        <option value="rejected">Ditolak (Rejected)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">
                        Catatan Verifikasi {['revision', 'rejected'].includes(verifyDecision) ? '(Wajib diisi)' : '(Opsional)'}
                      </label>
                      <input
                        type="text"
                        required={['revision', 'rejected'].includes(verifyDecision)}
                        value={verifyNotes}
                        onChange={(e) => setVerifyNotes(e.target.value)}
                        placeholder="Tuliskan alasan atau arahan kepada calon siswa"
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-navy-800 px-5 py-2.5 text-xs font-bold text-white hover:bg-navy-900"
                  >
                    Simpan Keputusan Verifikasi
                  </button>
                </form>

                {feedback && (
                  <div
                    className={`no-print mt-4 rounded-xl border px-4 py-3 text-sm font-medium ${
                      feedback.type === 'success'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}
                  >
                    {feedback.text}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">
                  {route === 'verification-queue' ? 'Antrean Verifikasi Pendaftar' : 'Seluruh Data Pendaftar'}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Cari kode / nama / NISN..."
                    value={regSearch}
                    onChange={(e) => setRegSearch(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  {route === 'registrations' && (
                    <select
                      value={regStatusFilter}
                      onChange={(e) => setRegStatusFilter(e.target.value)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    >
                      <option value="">Semua Status</option>
                      <option value="draft">Draft</option>
                      <option value="submitted">Dikirim</option>
                      <option value="under_review">Ditinjau</option>
                      <option value="revision">Revisi</option>
                      <option value="approved">Approved</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  )}
                  <select
                    value={regMajorFilter}
                    onChange={(e) => setRegMajorFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  >
                    <option value="">Semua Jurusan</option>
                    {regMajors.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const params = new URLSearchParams();
                      if (route === 'verification-queue') {
                        params.set('status', 'queue');
                      } else if (regStatusFilter) {
                        params.set('status', regStatusFilter);
                      }
                      if (regMajorFilter) params.set('major_id', regMajorFilter);
                      if (regSearch.trim()) params.set('search', regSearch.trim());
                      apiDownload(`/api/admin/registrations/export?${params.toString()}`, 'data-pendaftar-ppdb.xlsx');
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold whitespace-nowrap text-white hover:bg-emerald-700"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    Unduh Excel
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-slate-200 text-slate-500 uppercase">
                    <tr>
                      <th className="py-2.5 pr-4">Kode</th>
                      <th className="py-2.5 pr-4">Nama Siswa</th>
                      <th className="py-2.5 pr-4">Jurusan</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5 pr-4">Pembayaran</th>
                      <th className="py-2.5">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {regList.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">
                          Tidak ada data pendaftar yang sesuai filter.
                        </td>
                      </tr>
                    ) : (
                      regList
                        .slice(
                          (Math.min(regPage, Math.max(1, Math.ceil(regList.length / regPageSize))) - 1) * regPageSize,
                          Math.min(regPage, Math.max(1, Math.ceil(regList.length / regPageSize))) * regPageSize
                        )
                        .map((r) => (
                        <tr key={r.id}>
                          <td className="py-3 pr-4 font-mono font-semibold text-slate-800">{r.registration_code || 'DRAFT'}</td>
                          <td className="py-3 pr-4">
                            <p className="font-semibold text-slate-900">{r.student_name}</p>
                            <p className="text-xs text-slate-500">{r.previous_school || r.email}</p>
                          </td>
                          <td className="py-3 pr-4 text-slate-700">{r.major_name || '—'}</td>
                          <td className="py-3 pr-4">
                            <StatusBadge status={r.status} />
                          </td>
                          <td className="py-3 pr-4">
                            <StatusBadge status={r.payment_status || 'unpaid'} />
                          </td>
                          <td className="py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openRegDetail(r.id)}
                                className="shrink-0 rounded-md border border-navy-200 bg-navy-50 px-2.5 py-1 font-bold whitespace-nowrap text-navy-800 hover:bg-navy-100"
                              >
                                Detail & Verifikasi
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const studentLabel = r.student_name || r.email || `Pendaftar #${r.id}`;
                                  setConfirmDelete({
                                    title: 'Hapus Akun Calon Siswa?',
                                    description: `Akun "${studentLabel}" (${r.email || '-'}, kode ${r.registration_code || 'DRAFT'}) beserta seluruh data formulir, dokumen unggahan, tagihan pembayaran, dan jadwal tes akan dihapus permanen. Tindakan ini tidak dapat dibatalkan.`,
                                    confirmLabel: 'Ya, Hapus Akun Permanen',
                                    onConfirm: async () => {
                                      const res = await apiFetch<{ message: string }>(
                                        `/api/admin/registrations/${r.id}/account`,
                                        { method: 'DELETE' }
                                      );
                                      setFeedback({ type: 'success', text: res.message });
                                      await loadRegistrations();
                                    },
                                  });
                                }}
                                title="Hapus Akun Siswa"
                                aria-label="Hapus Akun Siswa"
                                className="inline-flex shrink-0 items-center justify-center rounded-md border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {(() => {
                const totalItems = regList.length;
                const totalPages = Math.max(1, Math.ceil(totalItems / regPageSize));
                const currentPage = Math.min(regPage, totalPages);
                const startItem = totalItems === 0 ? 0 : (currentPage - 1) * regPageSize + 1;
                const endItem = Math.min(currentPage * regPageSize, totalItems);

                const pageItems: Array<number | 'ellipsis'> = [];
                if (totalPages <= 7) {
                  for (let p = 1; p <= totalPages; p += 1) pageItems.push(p);
                } else {
                  const windowPages = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
                  const sorted = Array.from(windowPages)
                    .filter((p) => p >= 1 && p <= totalPages)
                    .sort((a, b) => a - b);
                  for (let i = 0; i < sorted.length; i += 1) {
                    if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
                      pageItems.push('ellipsis');
                    }
                    pageItems.push(sorted[i]);
                  }
                }

                return (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 text-xs text-slate-600">
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                        <span>Tampilkan</span>
                        <select
                          value={regPageSize}
                          onChange={(e) => {
                            setRegPageSize(Number(e.target.value) as 10 | 30 | 50 | 100);
                            setRegPage(1);
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                        >
                          <option value={10}>10</option>
                          <option value={30}>30</option>
                          <option value={50}>50</option>
                          <option value={100}>100</option>
                        </select>
                        <span>baris</span>
                      </label>
                      <span className="tabular-nums text-slate-500">
                        Menampilkan <strong className="text-slate-800">{startItem}</strong>–
                        <strong className="text-slate-800">{endItem}</strong> dari{' '}
                        <strong className="text-slate-800">{totalItems}</strong> data
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={currentPage <= 1}
                        onClick={() => setRegPage(Math.max(1, currentPage - 1))}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Sebelumnya
                      </button>

                      {pageItems.map((item, idx) =>
                        item === 'ellipsis' ? (
                          <span key={`ellipsis-${idx}`} className="px-1.5 text-slate-400">
                            ...
                          </span>
                        ) : (
                          <button
                            key={item}
                            type="button"
                            onClick={() => setRegPage(item)}
                            aria-current={item === currentPage ? 'page' : undefined}
                            className={`min-w-[30px] rounded-lg border px-2.5 py-1.5 text-xs font-bold tabular-nums ${
                              item === currentPage
                                ? 'border-navy-800 bg-navy-800 text-white'
                                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {item}
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        disabled={currentPage >= totalPages}
                        onClick={() => setRegPage(Math.min(totalPages, currentPage + 1))}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        Berikutnya
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* ==================== PAYMENTS MONITORING ==================== */}
      {route === 'payments' && paymentsData && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Transaksi Pembayaran PPDB</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="py-2.5 pr-4">Invoice & Kanal</th>
                    <th className="py-2.5 pr-4">Peserta</th>
                    <th className="py-2.5 pr-4">Nominal</th>
                    <th className="py-2.5 pr-4">Status</th>
                    <th className="py-2.5">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {paymentsData.payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3 pr-4">
                        <p className="font-mono font-bold text-slate-900">{p.invoice_number}</p>
                        <p className="font-mono text-xs text-slate-500">
                          {p.payment_gateway === 'midtrans_sandbox' ? 'Midtrans' : 'VA'} · {p.bank_code}
                          {!p.va_number.startsWith('MT-SNAP-') ? ` · ${p.va_number}` : ''}
                        </p>
                      </td>
                      <td className="py-3 pr-4">
                        <p className="font-semibold text-slate-900">{p.student_name}</p>
                        <p className="font-mono text-xs text-slate-500">{p.registration_code}</p>
                      </td>
                      <td className="py-3 pr-4 tabular-nums font-mono font-bold text-slate-900">
                        {formatRupiah(p.amount)}
                      </td>
                      <td className="py-3 pr-4">
                        <StatusBadge status={p.status} />
                      </td>
                      <td className="py-3">
                        {p.status !== 'paid' ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {p.payment_gateway === 'midtrans_sandbox' && paymentsData.midtrans?.configured && (
                              <button
                                type="button"
                                disabled={syncingPaymentId === p.id}
                                onClick={async () => {
                                  setSyncingPaymentId(p.id);
                                  try {
                                    const res = await apiFetch<{ message: string }>(`/api/admin/payments/${p.id}/sync`, {
                                      method: 'POST',
                                    });
                                    setFeedback({ type: 'success', text: res.message });
                                    const refreshed = await apiFetch<{
                                      payments: Payment[];
                                      logs: PaymentLog[];
                                      midtrans?: { configured: boolean; isProduction: boolean };
                                    }>('/api/admin/payments');
                                    setPaymentsData(refreshed);
                                  } catch (err) {
                                    setFeedback({
                                      type: 'error',
                                      text: err instanceof Error ? err.message : 'Gagal sinkronisasi Midtrans.',
                                    });
                                  } finally {
                                    setSyncingPaymentId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-navy-200 bg-navy-50 px-2.5 py-1 text-xs font-bold text-navy-800 hover:bg-navy-100 disabled:opacity-50"
                              >
                                <RefreshCw className={`h-3 w-3 ${syncingPaymentId === p.id ? 'animate-spin' : ''}`} />
                                Cek Midtrans
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await apiFetch<{ message: string }>(`/api/admin/payments/${p.id}/confirm`, {
                                    method: 'POST',
                                  });
                                  setFeedback({ type: 'success', text: res.message });
                                  const refreshed = await apiFetch<{
                                    payments: Payment[];
                                    logs: PaymentLog[];
                                    midtrans?: { configured: boolean; isProduction: boolean };
                                  }>('/api/admin/payments');
                                  setPaymentsData(refreshed);
                                } catch (err) {
                                  setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal konfirmasi.' });
                                }
                              }}
                              className="rounded-md bg-emerald-700 px-3 py-1 text-xs font-bold text-white hover:bg-emerald-800"
                            >
                              Konfirmasi Lunas
                            </button>
                          </div>
                        ) : (
                          <span className="tabular-nums text-slate-500">{formatDateTime(p.paid_at)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="text-sm font-bold text-slate-900">Audit Payment Logs</h3>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="py-2 pr-4">Waktu</th>
                    <th className="py-2 pr-4">Invoice / VA</th>
                    <th className="py-2 pr-4">Event</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2">Idempotency Key</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {paymentsData.logs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2.5 pr-4 tabular-nums text-slate-500">{formatDateTime(log.created_at)}</td>
                      <td className="py-2.5 pr-4 font-mono text-slate-800">{log.invoice_number}</td>
                      <td className="py-2.5 pr-4 font-mono font-semibold text-slate-900">{log.event_type}</td>
                      <td className="py-2.5 pr-4">
                        <StatusBadge status={log.status} />
                      </td>
                      <td className="py-2.5 font-mono text-xs text-slate-500">{log.idempotency_key || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== RECEIPTS LIST ==================== */}
      {route === 'receipts' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Daftar Kartu Bukti Pendaftaran Resmi</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="py-2.5 pr-4">No. Bukti</th>
                    <th className="py-2.5 pr-4">Kode Pendaftaran</th>
                    <th className="py-2.5 pr-4">Nama Siswa</th>
                    <th className="py-2.5 pr-4">Jurusan</th>
                    <th className="py-2.5 pr-4">Diterbitkan</th>
                    <th className="py-2.5">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {receiptsList.map((rec) => (
                    <tr key={String(rec.id)}>
                      <td className="py-3 pr-4 font-mono font-bold text-navy-900">{String(rec.receipt_number)}</td>
                      <td className="py-3 pr-4 font-mono text-slate-800">{String(rec.registration_code)}</td>
                      <td className="py-3 pr-4 font-semibold text-slate-900">{String(rec.student_name)}</td>
                      <td className="py-3 pr-4 text-slate-600">{String(rec.major_name || '-')}</td>
                      <td className="py-3 pr-4 tabular-nums text-slate-500">{formatDateTime(String(rec.issued_at))}</td>
                      <td className="py-3">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewReceipt({
                              receiptNumber: String(rec.receipt_number),
                              verificationToken: String(rec.verification_token),
                              issuedAt: String(rec.issued_at),
                              registrationCode: String(rec.registration_code),
                              studentName: String(rec.student_name),
                              nisn: String(rec.nisn || '-'),
                              birthPlace: String(rec.birth_place || '-'),
                              birthDate: String(rec.birth_date || '-'),
                              previousSchool: String(rec.previous_school || '-'),
                              majorName: String(rec.major_name || '-'),
                              periodName: String(rec.period_name || '-'),
                              academicYear: String(rec.academic_year || '-'),
                              invoiceNumber: String(rec.invoice_number || '-'),
                              bankCode: String(rec.bank_code || '-'),
                              amount: Number(rec.amount || 0),
                              paidAt: String(rec.paid_at || rec.issued_at),
                              pasFotoDocId: rec.pas_foto_id ? Number(rec.pas_foto_id) : null,
                            })
                          }
                          className="rounded-md bg-navy-800 px-3 py-1 font-bold text-white hover:bg-navy-900"
                        >
                          Pratinjau & Unduh PNG/JPG
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {previewReceipt && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">Kartu Bukti: {previewReceipt.studentName}</h3>
                <button
                  type="button"
                  onClick={() => setPreviewReceipt(null)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-900"
                >
                  Tutup Pratinjau
                </button>
              </div>
              <ReceiptCanvas data={previewReceipt} />
            </div>
          )}
        </div>
      )}

      {/* ==================== EXAMS MANAGEMENT ==================== */}
      {route === 'exams' && examsData && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFeedback(null);
              try {
                if (editingExamId) {
                  const res = await apiFetch<{ message: string }>(`/api/admin/exams/${editingExamId}`, {
                    method: 'PUT',
                    body: JSON.stringify(examForm),
                  });
                  setFeedback({ type: 'success', text: res.message });
                  setEditingExamId(null);
                } else {
                  const res = await apiFetch<{ message: string }>('/api/admin/exams', {
                    method: 'POST',
                    body: JSON.stringify(examForm),
                  });
                  setFeedback({ type: 'success', text: res.message });
                }
                setExamForm((prev) => ({
                  ...prev,
                  title: '',
                  exam_date: '',
                  start_time: '08:00',
                  end_time: '10:30',
                  location: '',
                  capacity: 30,
                  notes: '',
                }));
                const refreshed = await apiFetch<NonNullable<typeof examsData>>('/api/admin/exams');
                setExamsData(refreshed);
              } catch (err) {
                setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan jadwal.' });
              }
            }}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">
                {editingExamId ? 'Edit Sesi Jadwal Tes Offline' : 'Buat Sesi Jadwal Tes Offline'}
              </h2>
              {editingExamId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingExamId(null);
                    setExamForm({
                      ppdb_period_id:
                        examsData.periods.find((p) => p.is_active === 1)?.id || examsData.periods[0]?.id || 0,
                      title: '',
                      exam_date: '',
                      start_time: '08:00',
                      end_time: '10:30',
                      location: '',
                      capacity: 30,
                      notes: '',
                    });
                  }}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Batal Edit
                </button>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Periode PPDB</label>
                <select
                  value={examForm.ppdb_period_id}
                  onChange={(e) => setExamForm({ ...examForm, ppdb_period_id: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  {examsData.periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Sesi / Ruang</label>
                <input
                  type="text"
                  required
                  placeholder="cth. Sesi 1 - Lab Komputer 1"
                  value={examForm.title}
                  onChange={(e) => setExamForm({ ...examForm, title: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Tanggal Tes</label>
                <input
                  type="date"
                  required
                  value={examForm.exam_date}
                  onChange={(e) => setExamForm({ ...examForm, exam_date: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Jam Mulai – Selesai</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="time"
                    required
                    value={examForm.start_time}
                    onChange={(e) => setExamForm({ ...examForm, start_time: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
                  />
                  <input
                    type="time"
                    required
                    value={examForm.end_time}
                    onChange={(e) => setExamForm({ ...examForm, end_time: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Lokasi / Gedung</label>
                <input
                  type="text"
                  required
                  placeholder="cth. Gedung A Lt. 2"
                  value={examForm.location}
                  onChange={(e) => setExamForm({ ...examForm, location: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Kapasitas Peserta</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={examForm.capacity}
                  onChange={(e) => setExamForm({ ...examForm, capacity: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
              >
                {editingExamId ? <Edit3 className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingExamId ? 'Simpan Perubahan Jadwal' : 'Tambah Jadwal Tes'}
              </button>
            </div>
          </form>

          {/* Schedules & Attendance */}
          {examsData.schedules.map((sch) => {
            const filteredCandidates = examsData.eligibleUnassigned.filter((cand) => {
              if (assignMajorFilter && String(cand.major_id || '') !== assignMajorFilter) {
                return false;
              }
              if (assignSearch.trim()) {
                const q = assignSearch.trim().toLowerCase();
                const hay = `${cand.registration_code || ''} ${cand.student_name || ''} ${cand.major_name || ''} ${cand.major_code || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
              }
              return true;
            });

            return (
            <div key={sch.id} className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">{sch.title}</h3>
                  <p className="mt-1 text-xs text-slate-600 tabular-nums">
                    {formatDateOnly(sch.exam_date)} · {sch.start_time}–{sch.end_time} WIB · {sch.location} · Terisi{' '}
                    <strong>
                      {sch.assigned_count || 0} / {sch.capacity}
                    </strong>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAssignTargetScheduleId(assignTargetScheduleId === sch.id ? null : sch.id);
                      setSelectedAssignIds([]);
                      setAssignSearch('');
                      setAssignMajorFilter('');
                    }}
                    className="shrink-0 rounded-lg border border-navy-200 bg-navy-50 px-3 py-1.5 text-xs font-bold whitespace-nowrap text-navy-800 hover:bg-navy-100"
                  >
                    + Tempatkan Peserta ({examsData.eligibleUnassigned.length} siap)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingExamId(sch.id);
                      setExamForm({
                        ppdb_period_id: sch.ppdb_period_id,
                        title: sch.title,
                        exam_date: sch.exam_date,
                        start_time: sch.start_time,
                        end_time: sch.end_time,
                        location: sch.location,
                        capacity: sch.capacity,
                        notes: sch.notes || '',
                      });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-slate-700 hover:bg-slate-50"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/admin/exams/${sch.id}`, { method: 'DELETE' });
                      if (editingExamId === sch.id) setEditingExamId(null);
                      const refreshed = await apiFetch<NonNullable<typeof examsData>>('/api/admin/exams');
                      setExamsData(refreshed);
                    }}
                    className="shrink-0 rounded-lg border border-rose-200 p-1.5 text-rose-700 hover:bg-rose-50"
                    title="Hapus jadwal"
                    aria-label="Hapus jadwal"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {assignTargetScheduleId === sch.id && (
                <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs font-bold text-slate-800">
                      Pilih Peserta Lunas (Sudah Memiliki Bukti Pendaftaran) untuk Ditempatkan:
                    </p>
                    <span className="text-xs text-slate-500 tabular-nums">
                      Menampilkan {filteredCandidates.length} dari {examsData.eligibleUnassigned.length} peserta
                    </span>
                  </div>
                  {examsData.eligibleUnassigned.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">Semua peserta lunas sudah memiliki jadwal tes.</p>
                  ) : (
                    <>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          placeholder="Cari no. pendaftar, nama, atau jurusan..."
                          value={assignSearch}
                          onChange={(e) => setAssignSearch(e.target.value)}
                          className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-navy-800 focus:outline-none"
                        />
                        <select
                          value={assignMajorFilter}
                          onChange={(e) => setAssignMajorFilter(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-navy-800 focus:outline-none"
                        >
                          <option value="">Semua Jurusan</option>
                          {(examsData.majors || []).map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.code} — {m.name}
                            </option>
                          ))}
                        </select>
                        {filteredCandidates.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const filteredIds = filteredCandidates.map((c) => c.registration_id);
                              const allSelected = filteredIds.every((id) => selectedAssignIds.includes(id));
                              if (allSelected) {
                                setSelectedAssignIds(selectedAssignIds.filter((id) => !filteredIds.includes(id)));
                              } else {
                                setSelectedAssignIds(Array.from(new Set([...selectedAssignIds, ...filteredIds])));
                              }
                            }}
                            className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-slate-700 hover:bg-slate-100"
                          >
                            {filteredCandidates.every((c) => selectedAssignIds.includes(c.registration_id))
                              ? 'Batal Pilih Hasil Filter'
                              : 'Pilih Semua Hasil Filter'}
                          </button>
                        )}
                      </div>

                      {filteredCandidates.length === 0 ? (
                        <p className="mt-3 text-xs text-slate-500">Tidak ada peserta lunas yang cocok dengan pencarian atau filter jurusan.</p>
                      ) : (
                        <div className="mt-3 grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2">
                          {filteredCandidates.map((cand) => {
                            const checked = selectedAssignIds.includes(cand.registration_id);
                            return (
                              <label
                                key={cand.registration_id}
                                className="flex cursor-pointer items-start gap-2.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs hover:border-navy-300"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  className="mt-0.5"
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedAssignIds([...selectedAssignIds, cand.registration_id]);
                                    } else {
                                      setSelectedAssignIds(selectedAssignIds.filter((id) => id !== cand.registration_id));
                                    }
                                  }}
                                />
                                <div className="min-w-0">
                                  <p className="truncate text-slate-900">
                                    <strong className="font-mono">{cand.registration_code}</strong> · {cand.student_name}
                                  </p>
                                  <p className="mt-0.5 truncate text-[11px] font-medium text-navy-800">
                                    Jurusan: {cand.major_name || 'Belum pilih jurusan'}
                                  </p>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await apiFetch<{ message: string }>(`/api/admin/exams/${sch.id}/assign`, {
                              method: 'POST',
                              body: JSON.stringify({ registration_ids: selectedAssignIds }),
                            });
                            setFeedback({ type: 'success', text: res.message });
                            setAssignTargetScheduleId(null);
                            const refreshed = await apiFetch<NonNullable<typeof examsData>>('/api/admin/exams');
                            setExamsData(refreshed);
                          } catch (err) {
                            setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menempatkan peserta.' });
                          }
                        }}
                        className="mt-3 rounded-lg bg-navy-800 px-4 py-1.5 text-xs font-bold text-white hover:bg-navy-900"
                      >
                        Simpan Penempatan ({selectedAssignIds.length})
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* Participant list & attendance */}
              {sch.participants && sch.participants.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-slate-200 text-slate-500 uppercase">
                      <tr>
                        <th className="py-2 pr-4">Kursi</th>
                        <th className="py-2 pr-4">Kode</th>
                        <th className="py-2 pr-4">Nama Peserta</th>
                        <th className="py-2 pr-4">Status Kehadiran</th>
                        <th className="py-2">Absensi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {sch.participants.map((pt) => (
                        <tr key={pt.id}>
                          <td className="py-2.5 pr-4 font-mono font-bold text-navy-900">{pt.seat_number}</td>
                          <td className="py-2.5 pr-4 font-mono">{pt.registration_code}</td>
                          <td className="py-2.5 pr-4 font-semibold text-slate-900">{pt.student_name}</td>
                          <td className="py-2.5 pr-4">
                            <StatusBadge status={pt.status} />
                          </td>
                          <td className="py-2.5">
                            <div className="flex gap-1.5">
                              {(['scheduled', 'completed', 'absent'] as const).map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={async () => {
                                    await apiFetch(`/api/admin/exams/participants/${pt.id}`, {
                                      method: 'PUT',
                                      body: JSON.stringify({ status: st }),
                                    });
                                    const refreshed = await apiFetch<NonNullable<typeof examsData>>('/api/admin/exams');
                                    setExamsData(refreshed);
                                  }}
                                  className={`rounded px-2 py-1 text-xs font-semibold ${
                                    pt.status === st
                                      ? 'bg-navy-800 text-white'
                                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                                  }`}
                                >
                                  {st === 'scheduled' ? 'Terjadwal' : st === 'completed' ? 'Hadir' : 'Absen'}
                                </button>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
          })}
        </div>
      )}

      {/* ==================== FASE 11: PENGUMUMAN KELULUSAN ==================== */}
      {route === 'graduation' && isMainAdmin && (
        <div className="space-y-6">
          {/* Period Selector + Template + Import Upload */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">1. Import Hasil Seleksi (Excel / CSV)</h2>
                <FileSpreadsheet className="h-5 w-5 text-navy-800" />
              </div>

              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Periode PPDB Target</label>
                <select
                  value={gradPeriodId}
                  onChange={(e) => {
                    const pid = Number(e.target.value);
                    setGradPeriodId(pid);
                    loadGraduation(pid);
                  }}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold"
                >
                  {gradOverview?.periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.academic_year})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    apiDownload(
                      `/api/admin/graduation/template?format=xlsx&ppdb_period_id=${gradPeriodId}`,
                      'template-pengumuman-kelulusan.xlsx'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Template (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    apiDownload(
                      `/api/admin/graduation/template?format=csv&ppdb_period_id=${gradPeriodId}`,
                      'template-pengumuman-kelulusan.csv'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Template (.csv)
                </button>
              </div>

              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4">
                <p className="text-xs font-semibold text-slate-700">
                  Unggah File Excel (.xlsx / .xls) atau CSV untuk Validasi & Preview:
                </p>
                <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900">
                  <Upload className="h-3.5 w-3.5" />
                  {gradUploading ? 'Memvalidasi File...' : 'Pilih & Upload File Kelulusan'}
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    disabled={gradUploading}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setFeedback(null);
                      setGradUploading(true);
                      try {
                        const fd = new FormData();
                        fd.append('ppdb_period_id', String(gradPeriodId));
                        fd.append('file', file);
                        const preview = await apiFetch<GraduationPreview>('/api/admin/graduation/upload', {
                          method: 'POST',
                          body: fd,
                        });
                        setGradPreview(preview);
                        setFeedback({
                          type: 'success',
                          text: `Validasi selesai: ${preview.valid_rows.length} baris valid, ${preview.invalid_rows.length} baris tidak valid.`,
                        });
                      } catch (err) {
                        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal membaca file.' });
                      } finally {
                        setGradUploading(false);
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            {/* Announcement Schedule & Publish Settings */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFeedback(null);
                try {
                  const parsedAnnDate = annDate ? new Date(annDate) : null;
                  const announceAtIso =
                    parsedAnnDate && !Number.isNaN(parsedAnnDate.getTime())
                      ? parsedAnnDate.toISOString()
                      : annDate || null;
                  const res = await apiFetch<{ message: string }>('/api/admin/graduation/announcement', {
                    method: 'POST',
                    body: JSON.stringify({
                      ppdb_period_id: gradPeriodId,
                      status: annStatus,
                      announce_at: announceAtIso,
                      notes: annNotes || null,
                    }),
                  });
                  setFeedback({ type: 'success', text: res.message });
                  await loadGraduation(gradPeriodId);
                } catch (err) {
                  setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan pengumuman.' });
                }
              }}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">2. Jadwal & Publikasi Pengumuman</h2>
                <StatusBadge status={gradResults?.announcement?.status || 'draft'} />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Status Publikasi</label>
                  <select
                    value={annStatus}
                    onChange={(e) => setAnnStatus(e.target.value as typeof annStatus)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold"
                  >
                    <option value="draft">Draft (Disembunyikan)</option>
                    <option value="published">Publikasikan (Buka sesuai jadwal)</option>
                    <option value="unpublished">Tarik / Nonaktifkan Pengumuman</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Tanggal & Jam Rilis (Opsional)</label>
                  <input
                    type="datetime-local"
                    value={annDate}
                    onChange={(e) => setAnnDate(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Catatan Umum Pengumuman</label>
                <input
                  type="text"
                  value={annNotes}
                  onChange={(e) => setAnnNotes(e.target.value)}
                  placeholder="cth. Daftar ulang dibuka tanggal..."
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-navy-800 px-5 py-2 text-xs font-bold text-white hover:bg-navy-900"
              >
                Simpan Pengaturan Pengumuman
              </button>
            </form>
          </div>

          {/* Preview Box (when file uploaded) */}
          {gradPreview && (
            <div className="space-y-4 rounded-xl border-2 border-navy-700 bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-navy-900">
                    Preview Import: {gradPreview.file_name}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                    Total: {gradPreview.total_rows} baris ·{' '}
                    <strong className="text-emerald-700">Valid: {gradPreview.valid_rows.length}</strong> ·{' '}
                    <strong className="text-rose-700">Tidak Valid: {gradPreview.invalid_rows.length}</strong>
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/admin/graduation/preview/${gradPreview.token}/cancel`, { method: 'POST' });
                      setGradPreview(null);
                    }}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Batalkan
                  </button>
                  <button
                    type="button"
                    disabled={gradPreview.valid_rows.length === 0}
                    onClick={async () => {
                      try {
                        const res = await apiFetch<{ message: string }>(
                          `/api/admin/graduation/preview/${gradPreview.token}/confirm`,
                          { method: 'POST' }
                        );
                        setGradPreview(null);
                        setFeedback({ type: 'success', text: res.message });
                        await loadGraduation(gradPeriodId);
                      } catch (err) {
                        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal konfirmasi import.' });
                      }
                    }}
                    className="rounded-lg bg-emerald-700 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    Konfirmasi & Simpan ({gradPreview.valid_rows.length} Data Valid)
                  </button>
                </div>
              </div>

              {gradPreview.invalid_rows.length > 0 && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-4">
                  <p className="text-xs font-bold text-rose-800">Baris Tidak Valid (Tidak Akan Diimpor):</p>
                  <div className="mt-2 max-h-48 overflow-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead className="text-rose-700">
                        <tr>
                          <th className="py-1 pr-3">Baris</th>
                          <th className="py-1 pr-3">No. Pendaftaran</th>
                          <th className="py-1 pr-3">Nama di File</th>
                          <th className="py-1">Keterangan Error</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rose-200">
                        {gradPreview.invalid_rows.map((errRow) => (
                          <tr key={`${errRow.row_number}-${errRow.registration_number}`}>
                            <td className="py-1.5 pr-3 font-mono font-bold">#{errRow.row_number}</td>
                            <td className="py-1.5 pr-3 font-mono">{errRow.registration_number}</td>
                            <td className="py-1.5 pr-3">{errRow.student_name}</td>
                            <td className="py-1.5 text-rose-900">{errRow.error_message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {gradPreview.valid_rows.length > 0 && (
                <div className="max-h-56 overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 uppercase">
                      <tr>
                        <th className="px-3 py-2">Baris</th>
                        <th className="px-3 py-2">No. Pendaftaran</th>
                        <th className="px-3 py-2">Nama Siswa</th>
                        <th className="px-3 py-2">Jurusan</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Catatan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {gradPreview.valid_rows.map((v) => (
                        <tr key={v.row_number}>
                          <td className="px-3 py-2 font-mono">#{v.row_number}</td>
                          <td className="px-3 py-2 font-mono font-semibold">{v.registration_number}</td>
                          <td className="px-3 py-2 font-semibold">{v.student_name}</td>
                          <td className="px-3 py-2">{v.major_name}</td>
                          <td className="px-3 py-2">
                            <StatusBadge status={v.result_status} />
                          </td>
                          <td className="px-3 py-2 text-slate-600">{v.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Selection Results Table + Filter + Export + Manual Edit */}
          {gradResults && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Daftar Hasil Seleksi Tersimpan</h2>
                  <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                    LULUS: <strong className="text-emerald-700">{gradResults.stats.passed}</strong> · TIDAK LULUS:{' '}
                    <strong className="text-rose-700">{gradResults.stats.failed}</strong> · PENDING:{' '}
                    <strong>{gradResults.stats.pending}</strong>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Cari nama / nomor..."
                    value={gradSearch}
                    onChange={(e) => setGradSearch(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <select
                    value={gradMajorFilter}
                    onChange={(e) => setGradMajorFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  >
                    <option value="">Semua Jurusan</option>
                    {gradResults.majors.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={gradStatusFilter}
                    onChange={(e) => setGradStatusFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  >
                    <option value="">Semua Status</option>
                    <option value="passed">LULUS</option>
                    <option value="failed">TIDAK LULUS</option>
                    <option value="pending">PENDING</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const qs = new URLSearchParams({ format: 'xlsx', ppdb_period_id: String(gradPeriodId) });
                      if (gradMajorFilter) qs.set('major_id', gradMajorFilter);
                      if (gradStatusFilter) qs.set('result_status', gradStatusFilter);
                      apiDownload(`/api/admin/graduation/export?${qs.toString()}`, 'laporan-hasil-seleksi.xlsx');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-navy-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-navy-900"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export Excel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const qs = new URLSearchParams({ format: 'csv', ppdb_period_id: String(gradPeriodId) });
                      if (gradMajorFilter) qs.set('major_id', gradMajorFilter);
                      if (gradStatusFilter) qs.set('result_status', gradStatusFilter);
                      apiDownload(`/api/admin/graduation/export?${qs.toString()}`, 'laporan-hasil-seleksi.csv');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-50"
                  >
                    Export CSV
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-slate-200 text-slate-500 uppercase">
                    <tr>
                      <th className="py-2.5 pr-4">No. Pendaftaran</th>
                      <th className="py-2.5 pr-4">Nama Siswa</th>
                      <th className="py-2.5 pr-4">Jurusan</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5 pr-4">Diperbarui Oleh</th>
                      <th className="py-2.5">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {gradResults.results.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">
                          Belum ada data kelulusan yang diimpor pada periode ini.
                        </td>
                      </tr>
                    ) : (
                      gradResults.results.map((row) => (
                        <tr key={row.id}>
                          <td className="py-3 pr-4 font-mono font-semibold text-slate-900">{row.registration_code}</td>
                          <td className="py-3 pr-4">
                            <p className="font-semibold text-slate-900">{row.student_name}</p>
                            {row.announcement_note && (
                              <p className="text-xs text-slate-500">Catatan: {row.announcement_note}</p>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-slate-700">{row.major_name}</td>
                          <td className="py-3 pr-4">
                            <StatusBadge status={row.result_status} />
                          </td>
                          <td className="py-3 pr-4 text-slate-600">
                            <p>{row.updater_name || '—'}</p>
                            <p className="tabular-nums text-xs text-slate-400">{formatDateTime(row.updated_at)}</p>
                          </td>
                          <td className="py-3">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingResult(row);
                                setEditResStatus(row.result_status);
                                setEditResNote(row.announcement_note || '');
                                setEditResConfirm(false);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="h-3 w-3" />
                              Edit Manual
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Import History */}
          {gradOverview && gradOverview.imports.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="text-sm font-bold text-slate-900">Riwayat Import Excel / CSV</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-slate-200 text-slate-500 uppercase">
                    <tr>
                      <th className="py-2 pr-4">Waktu Import</th>
                      <th className="py-2 pr-4">Nama File</th>
                      <th className="py-2 pr-4">Admin</th>
                      <th className="py-2 pr-4">Berhasil / Gagal</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {gradOverview.imports.map((imp) => (
                      <tr key={imp.id}>
                        <td className="py-2.5 pr-4 tabular-nums text-slate-500">{formatDateTime(imp.imported_at)}</td>
                        <td className="py-2.5 pr-4 font-semibold text-slate-900">{imp.file_name}</td>
                        <td className="py-2.5 pr-4 text-slate-700">{imp.admin_name}</td>
                        <td className="py-2.5 pr-4 tabular-nums">
                          <span className="font-bold text-emerald-700">{imp.success_rows}</span> /{' '}
                          <span className="font-bold text-rose-700">{imp.failed_rows}</span> (dari {imp.total_rows})
                        </td>
                        <td className="py-2.5 font-semibold uppercase text-slate-700">{imp.import_status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Manual Edit Modal */}
          {editingResult && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    const res = await apiFetch<{ message: string }>(`/api/admin/graduation/results/${editingResult.id}`, {
                      method: 'PUT',
                      body: JSON.stringify({
                        result_status: editResStatus,
                        announcement_note: editResNote,
                        confirm_change: editResConfirm,
                      }),
                    });
                    setEditingResult(null);
                    setFeedback({ type: 'success', text: res.message });
                    await loadGraduation(gradPeriodId);
                  } catch (err) {
                    setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal mengubah hasil.' });
                  }
                }}
                className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-bold text-slate-900">Edit Manual Hasil Seleksi</h3>
                  <button
                    type="button"
                    onClick={() => setEditingResult(null)}
                    className="rounded p-1 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Peserta: <strong className="text-slate-900">{editingResult.student_name}</strong> (
                  <span className="font-mono">{editingResult.registration_code}</span>)
                </p>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Status Kelulusan</label>
                  <select
                    value={editResStatus}
                    onChange={(e) => setEditResStatus(e.target.value as typeof editResStatus)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold"
                  >
                    <option value="passed">LULUS</option>
                    <option value="failed">TIDAK LULUS</option>
                    <option value="pending">PENDING</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Catatan Pengumuman</label>
                  <textarea
                    rows={2}
                    value={editResNote}
                    onChange={(e) => setEditResNote(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <input
                    type="checkbox"
                    required
                    checked={editResConfirm}
                    onChange={(e) => setEditResConfirm(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Saya mengonfirmasi perubahan hasil seleksi ini dan memahami perubahan akan dicatat dalam riwayat audit.</span>
                </label>

                {editingResult.logs && editingResult.logs.length > 0 && (
                  <div className="border-t border-slate-200 pt-3 text-xs text-slate-500">
                    <p className="font-bold text-slate-700">Riwayat Perubahan Terakhir:</p>
                    {editingResult.logs.map((l) => (
                      <p key={l.id} className="mt-1">
                        {l.previous_status || 'awal'} → <strong>{l.new_status}</strong> ({l.change_source}) oleh{' '}
                        {l.actor_name} · {formatDateTime(l.changed_at)}
                      </p>
                    ))}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingResult(null)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                  >
                    Simpan Perubahan
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* ==================== REPORTS ==================== */}
      {route === 'reports' && (
        <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-6">
          <div className="no-print flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Laporan Rekapitulasi PPDB SMKS Global Prima Islamic School</h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={repPeriodFilter}
                onChange={(e) => setRepPeriodFilter(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              >
                <option value="">Semua Periode</option>
                {reportPeriods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                value={repMajorFilter}
                onChange={(e) => setRepMajorFilter(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              >
                <option value="">Semua Jurusan</option>
                {reportMajors.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <select
                value={repStatusFilter}
                onChange={(e) => setRepStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              >
                <option value="">Semua Status</option>
                <option value="approved">Approved</option>
                <option value="submitted">Dikirim</option>
                <option value="revision">Revisi</option>
                <option value="rejected">Ditolak</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  const qs = new URLSearchParams();
                  if (repPeriodFilter) qs.set('period_id', repPeriodFilter);
                  if (repMajorFilter) qs.set('major_id', repMajorFilter);
                  if (repStatusFilter) qs.set('status', repStatusFilter);
                  apiDownload(`/api/admin/reports/export?${qs.toString()}`, 'laporan-ppdb-smk-global-prima.csv');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-800 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-navy-900"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-50"
              >
                <Printer className="h-3.5 w-3.5" />
                Cetak
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-slate-200 text-slate-500 uppercase">
                <tr>
                  <th className="py-2.5 pr-3">Kode</th>
                  <th className="py-2.5 pr-3">Nama Siswa</th>
                  <th className="py-2.5 pr-3">Jurusan</th>
                  <th className="py-2.5 pr-3">Verifikasi</th>
                  <th className="py-2.5 pr-3">Pembayaran</th>
                  <th className="py-2.5 pr-3">Tes</th>
                  <th className="py-2.5">Kelulusan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {reportRows.map((row) => (
                  <tr key={String(row.id)}>
                    <td className="py-2.5 pr-3 font-mono font-semibold">{String(row.registration_code || 'DRAFT')}</td>
                    <td className="py-2.5 pr-3 font-semibold text-slate-900">{String(row.student_name)}</td>
                    <td className="py-2.5 pr-3">{String(row.major_name || '-')}</td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge status={String(row.status)} />
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge status={String(row.payment_status)} />
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge status={String(row.exam_status)} />
                    </td>
                    <td className="py-2.5">
                      <StatusBadge
                        status={
                          row.selection_status === 'failed'
                            ? 'selection_failed'
                            : row.selection_status === 'pending' || !row.selection_status
                              ? 'selection_pending'
                              : String(row.selection_status)
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== SETTINGS ==================== */}
      {route === 'settings' && isMainAdmin && (
        <div className="space-y-6">
          {/* Periods Management */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Pengaturan Periode & Biaya Pendaftaran PPDB</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="bg-[#dbeee7] py-2 pr-4">Gelombang</th>
                    <th className="bg-[#dbeee7] py-2 pr-4">Tahun Ajaran</th>
                    <th className="bg-[#dbeee7] py-2 pr-4">Tanggal</th>
                    <th className="bg-[#dbeee7] py-2 pr-4">Biaya</th>
                    <th className="bg-[#dbeee7] py-2 pr-4">Status</th>
                    <th className="bg-[#dbeee7] py-2">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {settingsPeriods.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3 pr-4 font-semibold text-slate-900">{p.name}</td>
                      <td className="py-3 pr-4 font-mono">{p.academic_year}</td>
                      <td className="py-3 pr-4 tabular-nums">
                        {p.start_date} s/d {p.end_date}
                      </td>
                      <td className="py-3 pr-4 tabular-nums font-mono font-bold text-navy-900">
                        {formatRupiah(p.registration_fee)}
                      </td>
                      <td className="py-3 pr-4">
                        {p.is_active === 1 ? (
                          <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Aktif
                          </span>
                        ) : (
                          <span className="text-slate-500">Nonaktif</span>
                        )}
                      </td>
                      <td className="py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingPeriod(p)}
                            className="shrink-0 rounded border border-slate-300 px-2.5 py-1 font-semibold whitespace-nowrap text-slate-700 hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          {p.is_active !== 1 && (
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/admin/settings/periods/${p.id}/activate`, { method: 'POST' });
                                const res = await apiFetch<{ periods: PpdbPeriod[]; majors: Major[] }>('/api/admin/settings');
                                setSettingsPeriods(res.periods);
                                setSettingsMajors(res.majors);
                                setFeedback({ type: 'success', text: 'Periode aktif berhasil diubah.' });
                              }}
                              className="shrink-0 rounded bg-navy-800 px-2.5 py-1 font-bold whitespace-nowrap text-white hover:bg-navy-900"
                            >
                              Aktifkan
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={p.is_active === 1}
                            title={
                              p.is_active === 1
                                ? 'Periode aktif tidak dapat dihapus. Aktifkan periode lain terlebih dahulu.'
                                : 'Hapus periode ini'
                            }
                            onClick={() => {
                              setConfirmDelete({
                                title: `Hapus Periode "${p.name}"?`,
                                description: `Periode PPDB "${p.name} (${p.academic_year})" akan dihapus permanen jika belum memiliki data pendaftar.`,
                                confirmLabel: 'Ya, Hapus Periode',
                                onConfirm: async () => {
                                  const res = await apiFetch<{ message: string }>(`/api/admin/settings/periods/${p.id}`, {
                                    method: 'DELETE',
                                  });
                                  if (editingPeriod?.id === p.id) setEditingPeriod(null);
                                  setFeedback({ type: 'success', text: res.message });
                                  const refreshed = await apiFetch<{ periods: PpdbPeriod[]; majors: Major[] }>(
                                    '/api/admin/settings'
                                  );
                                  setSettingsPeriods(refreshed.periods);
                                },
                              });
                            }}
                            aria-label={
                              p.is_active === 1
                                ? 'Periode aktif tidak dapat dihapus'
                                : `Hapus periode ${p.name}`
                            }
                            className="inline-flex shrink-0 items-center justify-center rounded border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Create or Edit Period Form */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  if (editingPeriod) {
                    const res = await apiFetch<{ message: string }>(`/api/admin/settings/periods/${editingPeriod.id}`, {
                      method: 'PUT',
                      body: JSON.stringify(editingPeriod),
                    });
                    setEditingPeriod(null);
                    setFeedback({ type: 'success', text: res.message });
                  } else {
                    const res = await apiFetch<{ message: string }>('/api/admin/settings/periods', {
                      method: 'POST',
                      body: JSON.stringify(newPeriod),
                    });
                    setNewPeriod({
                      name: '',
                      academic_year: '2026/2027',
                      start_date: '',
                      end_date: '',
                      registration_fee: 0,
                      description: '',
                    });
                    setFeedback({ type: 'success', text: res.message });
                  }
                  const refreshed = await apiFetch<{ periods: PpdbPeriod[]; majors: Major[] }>('/api/admin/settings');
                  setSettingsPeriods(refreshed.periods);
                } catch (err) {
                  setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan periode.' });
                }
              }}
              className="mt-6 space-y-3 border-t border-slate-200 pt-5"
            >
              <h3 className="text-sm font-bold text-slate-900">
                {editingPeriod ? `Edit Periode: ${editingPeriod.name}` : 'Tambah Gelombang / Periode Baru'}
              </h3>
              <div className="grid gap-3 sm:grid-cols-5">
                <input
                  type="text"
                  required
                  placeholder="Nama Gelombang"
                  value={editingPeriod ? editingPeriod.name : newPeriod.name}
                  onChange={(e) =>
                    editingPeriod
                      ? setEditingPeriod({ ...editingPeriod, name: e.target.value })
                      : setNewPeriod({ ...newPeriod, name: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  required
                  placeholder="Tahun Ajaran (2026/2027)"
                  value={editingPeriod ? editingPeriod.academic_year : newPeriod.academic_year}
                  onChange={(e) =>
                    editingPeriod
                      ? setEditingPeriod({ ...editingPeriod, academic_year: e.target.value })
                      : setNewPeriod({ ...newPeriod, academic_year: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="date"
                  required
                  value={editingPeriod ? editingPeriod.start_date : newPeriod.start_date}
                  onChange={(e) =>
                    editingPeriod
                      ? setEditingPeriod({ ...editingPeriod, start_date: e.target.value })
                      : setNewPeriod({ ...newPeriod, start_date: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="date"
                  required
                  value={editingPeriod ? editingPeriod.end_date : newPeriod.end_date}
                  onChange={(e) =>
                    editingPeriod
                      ? setEditingPeriod({ ...editingPeriod, end_date: e.target.value })
                      : setNewPeriod({ ...newPeriod, end_date: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="number"
                  min={0}
                  required
                  placeholder="Biaya (Rp)"
                  value={editingPeriod ? editingPeriod.registration_fee : newPeriod.registration_fee}
                  onChange={(e) =>
                    editingPeriod
                      ? setEditingPeriod({ ...editingPeriod, registration_fee: Number(e.target.value) })
                      : setNewPeriod({ ...newPeriod, registration_fee: Number(e.target.value) })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                >
                  {editingPeriod ? 'Simpan Perubahan Periode' : 'Tambah Periode'}
                </button>
                {editingPeriod && (
                  <button
                    type="button"
                    onClick={() => setEditingPeriod(null)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
                  >
                    Batal Edit
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* Majors Management */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Pengaturan Kompetensi Keahlian (Jurusan)</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="bg-[#f3fc9a] py-2 pr-4">Kode</th>
                    <th className="bg-[#f3fc9a] py-2 pr-4">Nama Jurusan</th>
                    <th className="bg-[#f3fc9a] py-2 pr-4">Kuota</th>
                    <th className="bg-[#f3fc9a] py-2 pr-4">Status</th>
                    <th className="bg-[#f3fc9a] py-2">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {settingsMajors.map((m) => (
                    <tr key={m.id}>
                      <td className="py-3 pr-4 font-mono font-bold text-navy-900">{m.code}</td>
                      <td className="py-3 pr-4 font-semibold text-slate-900">{m.name}</td>
                      <td className="py-3 pr-4 tabular-nums">{m.quota} kursi</td>
                      <td className="py-3 pr-4">{m.is_active === 1 ? 'Aktif' : 'Nonaktif'}</td>
                      <td className="py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingMajor(m)}
                            className="shrink-0 rounded border border-slate-300 px-2.5 py-1 font-semibold whitespace-nowrap text-slate-700 hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDelete({
                                title: `Hapus Jurusan "${m.name}"?`,
                                description: `Kompetensi keahlian ${m.code} — ${m.name} akan dihapus permanen jika belum dipilih oleh calon pendaftar.`,
                                confirmLabel: 'Ya, Hapus Jurusan',
                                onConfirm: async () => {
                                  const res = await apiFetch<{ message: string }>(`/api/admin/settings/majors/${m.id}`, {
                                    method: 'DELETE',
                                  });
                                  if (editingMajor?.id === m.id) setEditingMajor(null);
                                  setFeedback({ type: 'success', text: res.message });
                                  const refreshed = await apiFetch<{ periods: PpdbPeriod[]; majors: Major[] }>(
                                    '/api/admin/settings'
                                  );
                                  setSettingsMajors(refreshed.majors);
                                },
                              });
                            }}
                            title={`Hapus jurusan ${m.name}`}
                            aria-label={`Hapus jurusan ${m.name}`}
                            className="inline-flex shrink-0 items-center justify-center rounded border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  if (editingMajor) {
                    const res = await apiFetch<{ message: string }>(`/api/admin/settings/majors/${editingMajor.id}`, {
                      method: 'PUT',
                      body: JSON.stringify(editingMajor),
                    });
                    setEditingMajor(null);
                    setFeedback({ type: 'success', text: res.message });
                  } else {
                    const res = await apiFetch<{ message: string }>('/api/admin/settings/majors', {
                      method: 'POST',
                      body: JSON.stringify(newMajor),
                    });
                    setNewMajor({ code: '', name: '', quota: 60, description: '' });
                    setFeedback({ type: 'success', text: res.message });
                  }
                  const refreshed = await apiFetch<{ periods: PpdbPeriod[]; majors: Major[] }>('/api/admin/settings');
                  setSettingsMajors(refreshed.majors);
                } catch (err) {
                  setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan jurusan.' });
                }
              }}
              className="mt-6 space-y-3 border-t border-slate-200 pt-5"
            >
              <h3 className="text-sm font-bold text-slate-900">
                {editingMajor ? `Edit Jurusan: ${editingMajor.code}` : 'Tambah Jurusan Baru'}
              </h3>
              <div className="grid gap-3 sm:grid-cols-4">
                <input
                  type="text"
                  required
                  placeholder="Kode (cth. RPL)"
                  value={editingMajor ? editingMajor.code : newMajor.code}
                  onChange={(e) =>
                    editingMajor
                      ? setEditingMajor({ ...editingMajor, code: e.target.value })
                      : setNewMajor({ ...newMajor, code: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
                <input
                  type="text"
                  required
                  placeholder="Nama Lengkap Jurusan"
                  value={editingMajor ? editingMajor.name : newMajor.name}
                  onChange={(e) =>
                    editingMajor
                      ? setEditingMajor({ ...editingMajor, name: e.target.value })
                      : setNewMajor({ ...newMajor, name: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="number"
                  min={0}
                  required
                  placeholder="Kuota"
                  value={editingMajor ? editingMajor.quota : newMajor.quota}
                  onChange={(e) =>
                    editingMajor
                      ? setEditingMajor({ ...editingMajor, quota: Number(e.target.value) })
                      : setNewMajor({ ...newMajor, quota: Number(e.target.value) })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="Deskripsi Singkat"
                  value={editingMajor ? editingMajor.description || '' : newMajor.description}
                  onChange={(e) =>
                    editingMajor
                      ? setEditingMajor({ ...editingMajor, description: e.target.value })
                      : setNewMajor({ ...newMajor, description: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                >
                  {editingMajor ? 'Simpan Perubahan Jurusan' : 'Tambah Jurusan'}
                </button>
                {editingMajor && (
                  <button
                    type="button"
                    onClick={() => setEditingMajor(null)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
                  >
                    Batal Edit
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== KELOLA ADMIN (MAIN ADMIN ONLY) ==================== */}
      {route === 'admins' && isMainAdmin && (
        <div className="space-y-6">
          {/* Summary Bar */}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-bold text-slate-500 uppercase">Total Akun Admin</p>
              <p className="mt-2 tabular-nums font-mono text-2xl font-bold text-navy-900">{adminsList.length}</p>
              <p className="mt-1 text-xs text-slate-600">Terdaftar di sistem PPDB</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-bold text-slate-500 uppercase">Admin Utama</p>
              <p className="mt-2 tabular-nums font-mono text-2xl font-bold text-navy-900">
                {adminsList.filter((a) => a.admin_level === 'super_admin').length}
              </p>
              <p className="mt-1 text-xs text-emerald-700 font-medium">Akses penuh & dilindungi permanen</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-bold text-slate-500 uppercase">Admin Panitia Aktif</p>
              <p className="mt-2 tabular-nums font-mono text-2xl font-bold text-navy-900">
                {adminsList.filter((a) => a.admin_level === 'staff_admin' && a.is_active === 1).length}
              </p>
              <p className="mt-1 text-xs text-slate-600">Operasional PPDB (akses terbatas)</p>
            </div>
          </div>

          {/* Main Admin Self-Service Email & Password Settings */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Ubah Email & Kata Sandi Admin Utama</h2>
                <p className="mt-1 text-xs text-slate-600">
                  Hanya dapat diakses oleh <strong className="text-slate-800">Admin Utama</strong> sendiri dan wajib memverifikasi kata sandi saat ini sebelum menyimpan perubahan.
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-navy-200 bg-navy-50 px-3 py-1.5 text-xs font-semibold text-navy-800">
                <KeyRound className="h-3.5 w-3.5" />
                Akun Saya ({user.email})
              </span>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFeedback(null);
                if (mainAccountForm.new_password && mainAccountForm.new_password !== mainAccountForm.confirm_password) {
                  setFeedback({ type: 'error', text: 'Konfirmasi kata sandi baru tidak cocok.' });
                  return;
                }
                setSavingMainAccount(true);
                try {
                  const res = await apiFetch<{ message: string; user: AuthUser }>('/api/admin/admins/me', {
                    method: 'PUT',
                    body: JSON.stringify({
                      name: mainAccountForm.name,
                      email: mainAccountForm.email,
                      current_password: mainAccountForm.current_password,
                      new_password: mainAccountForm.new_password,
                    }),
                  });
                  onUserUpdated?.(res.user);
                  setMainAccountForm({
                    name: res.user.name,
                    email: res.user.email,
                    current_password: '',
                    new_password: '',
                    confirm_password: '',
                  });
                  setFeedback({ type: 'success', text: res.message });
                  await loadAdmins();
                } catch (err) {
                  setFeedback({
                    type: 'error',
                    text: err instanceof Error ? err.message : 'Gagal memperbarui akun Admin Utama.',
                  });
                } finally {
                  setSavingMainAccount(false);
                }
              }}
              className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
            >
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Nama Admin Utama *</label>
                <input
                  type="text"
                  required
                  value={mainAccountForm.name}
                  onChange={(e) => setMainAccountForm({ ...mainAccountForm, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Email Login Admin Utama *</label>
                <input
                  type="email"
                  required
                  value={mainAccountForm.email}
                  onChange={(e) => setMainAccountForm({ ...mainAccountForm, email: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Kata Sandi Saat Ini (Wajib) *</label>
                <input
                  type="password"
                  required
                  placeholder="Masukkan kata sandi aktif"
                  value={mainAccountForm.current_password}
                  onChange={(e) => setMainAccountForm({ ...mainAccountForm, current_password: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Kata Sandi Baru (Opsional, Min. 8 Karakter)</label>
                <input
                  type="password"
                  minLength={8}
                  placeholder="Kosongkan jika tidak diganti"
                  value={mainAccountForm.new_password}
                  onChange={(e) => setMainAccountForm({ ...mainAccountForm, new_password: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Konfirmasi Kata Sandi Baru</label>
                <input
                  type="password"
                  minLength={8}
                  placeholder="Ulangi kata sandi baru"
                  value={mainAccountForm.confirm_password}
                  onChange={(e) => setMainAccountForm({ ...mainAccountForm, confirm_password: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={savingMainAccount}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-60 sm:w-auto"
                >
                  <KeyRound className="h-4 w-4" />
                  {savingMainAccount ? 'Menyimpan...' : 'Simpan Perubahan Akun Utama'}
                </button>
              </div>
            </form>
          </div>

          {/* Add New Staff Admin Form */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Tambah Akun Admin Panitia Baru</h2>
                <p className="mt-1 text-xs text-slate-600">
                  Admin baru otomatis memiliki peran <strong className="text-slate-800">Admin Panitia</strong> (hanya akses operasional PPDB: Data Pendaftar, Verifikasi Berkas, Pembayaran VA, Bukti Pendaftaran, Jadwal Tes Offline, dan Laporan PPDB).
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
                <Lock className="h-3.5 w-3.5" />
                Admin Utama Dilindungi Server
              </span>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setCreatingAdmin(true);
                setFeedback(null);
                try {
                  const res = await apiFetch<{ message: string }>('/api/admin/admins', {
                    method: 'POST',
                    body: JSON.stringify(newAdmin),
                  });
                  setNewAdmin({ name: '', email: '', phone: '', password: '' });
                  setFeedback({ type: 'success', text: res.message });
                  await loadAdmins();
                } catch (err) {
                  setFeedback({
                    type: 'error',
                    text: err instanceof Error ? err.message : 'Gagal menambahkan akun admin baru.',
                  });
                } finally {
                  setCreatingAdmin(false);
                }
              }}
              className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
            >
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Nama Lengkap *</label>
                <input
                  type="text"
                  required
                  placeholder="cth. Panitia PPDB 1"
                  value={newAdmin.name}
                  onChange={(e) => setNewAdmin({ ...newAdmin, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Email Login *</label>
                <input
                  type="email"
                  required
                  placeholder="panitia@smkglobalprima.sch.id"
                  value={newAdmin.email}
                  onChange={(e) => setNewAdmin({ ...newAdmin, email: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">No. HP (Opsional)</label>
                <input
                  type="text"
                  placeholder="0812xxxxxxxx"
                  value={newAdmin.phone}
                  onChange={(e) => setNewAdmin({ ...newAdmin, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Kata Sandi Awal (Min. 8 Karakter) *</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  placeholder="Minimal 8 karakter"
                  value={newAdmin.password}
                  onChange={(e) => setNewAdmin({ ...newAdmin, password: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-4">
                <button
                  type="submit"
                  disabled={creatingAdmin}
                  className="inline-flex items-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-60"
                >
                  <UserPlus className="h-4 w-4" />
                  {creatingAdmin ? 'Menyimpan...' : 'Tambah Admin Panitia'}
                </button>
              </div>
            </form>
          </div>

          {/* Admins List Table */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Daftar Akun Admin</h2>
            <p className="mt-1 text-xs text-slate-600">
              Akun <strong className="text-slate-800">Admin Utama</strong> dilindungi permanen di server dan tidak dapat dinonaktifkan, dihapus, maupun direset kata sandinya oleh admin lain.
            </p>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 text-slate-500 uppercase">
                  <tr>
                    <th className="py-2.5 pr-4">Nama Admin</th>
                    <th className="py-2.5 pr-4">Email</th>
                    <th className="py-2.5 pr-4">No. HP</th>
                    <th className="py-2.5 pr-4">Tingkat Akses</th>
                    <th className="py-2.5 pr-4">Status</th>
                    <th className="py-2.5">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {adminsList.map((adm) => {
                    const isSuper = adm.admin_level === 'super_admin';
                    const isBusy = adminActionId === adm.id;
                    return (
                      <tr key={adm.id}>
                        <td className="py-3 pr-4 font-semibold text-slate-900">{adm.name}</td>
                        <td className="py-3 pr-4 font-mono text-xs text-slate-700">{adm.email}</td>
                        <td className="py-3 pr-4 text-slate-600">{adm.phone || '—'}</td>
                        <td className="py-3 pr-4">
                          {isSuper ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">
                              <ShieldCheck className="h-3.5 w-3.5" />
                              Admin Utama
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                              Admin Panitia
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-4">
                          {adm.is_active === 1 ? (
                            <span className="inline-flex rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                              Aktif
                            </span>
                          ) : (
                            <span className="inline-flex rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">
                              Nonaktif
                            </span>
                          )}
                        </td>
                        <td className="py-3">
                          {isSuper ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                              <Lock className="h-3.5 w-3.5 text-amber-600" />
                              Dilindungi Permanen
                            </span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setResetAdminTarget(adm);
                                  setResetAdminPassword('');
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                <KeyRound className="h-3 w-3" />
                                Reset Sandi
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={async () => {
                                  setAdminActionId(adm.id);
                                  setFeedback(null);
                                  try {
                                    const res = await apiFetch<{ message: string }>(`/api/admin/admins/${adm.id}/status`, {
                                      method: 'PUT',
                                      body: JSON.stringify({ is_active: adm.is_active !== 1 }),
                                    });
                                    setFeedback({ type: 'success', text: res.message });
                                    await loadAdmins();
                                  } catch (err) {
                                    setFeedback({
                                      type: 'error',
                                      text: err instanceof Error ? err.message : 'Gagal memperbarui status admin.',
                                    });
                                  } finally {
                                    setAdminActionId(null);
                                  }
                                }}
                                className={`shrink-0 rounded px-2.5 py-1 text-xs font-bold whitespace-nowrap disabled:opacity-50 ${
                                  adm.is_active === 1
                                    ? 'border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                    : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                }`}
                              >
                                {adm.is_active === 1 ? 'Nonaktifkan' : 'Aktifkan'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={async () => {
                                  setAdminActionId(adm.id);
                                  setFeedback(null);
                                  try {
                                    const res = await apiFetch<{ message: string }>(`/api/admin/admins/${adm.id}`, {
                                      method: 'DELETE',
                                    });
                                    setFeedback({ type: 'success', text: res.message });
                                    await loadAdmins();
                                  } catch (err) {
                                    setFeedback({
                                      type: 'error',
                                      text: err instanceof Error ? err.message : 'Gagal menghapus akun admin.',
                                    });
                                  } finally {
                                    setAdminActionId(null);
                                  }
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                Hapus
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {resetAdminTarget && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setAdminActionId(resetAdminTarget.id);
                  setFeedback(null);
                  try {
                    const res = await apiFetch<{ message: string }>(`/api/admin/admins/${resetAdminTarget.id}/password`, {
                      method: 'PUT',
                      body: JSON.stringify({ password: resetAdminPassword }),
                    });
                    setFeedback({ type: 'success', text: res.message });
                    setResetAdminTarget(null);
                    setResetAdminPassword('');
                  } catch (err) {
                    setFeedback({
                      type: 'error',
                      text: err instanceof Error ? err.message : 'Gagal mereset kata sandi.',
                    });
                  } finally {
                    setAdminActionId(null);
                  }
                }}
                className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-800">
                    Reset Kata Sandi: {resetAdminTarget.name} ({resetAdminTarget.email})
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setResetAdminTarget(null);
                      setResetAdminPassword('');
                    }}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800"
                  >
                    Batal
                  </button>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    required
                    minLength={8}
                    placeholder="Kata sandi baru (minimal 8 karakter)"
                    value={resetAdminPassword}
                    onChange={(e) => setResetAdminPassword(e.target.value)}
                    className="min-w-[240px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-navy-800 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={adminActionId === resetAdminTarget.id}
                    className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                  >
                    Simpan Kata Sandi Baru
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {previewDoc && (
        <PrivateDocViewer
          docId={previewDoc.id}
          title={previewDoc.title}
          mimeType={previewDoc.mimeType}
          onClose={() => setPreviewDoc(null)}
        />
      )}

      {confirmDelete && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    confirmDelete.tone === 'warning'
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  {confirmDelete.tone === 'warning' ? (
                    <RotateCcw className="h-5 w-5" />
                  ) : (
                    <Trash2 className="h-5 w-5" />
                  )}
                </div>
                <h3 className="text-base font-bold text-slate-900">{confirmDelete.title}</h3>
              </div>
              <button
                type="button"
                disabled={confirmDeleteBusy}
                onClick={() => setConfirmDelete(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
                aria-label="Tutup dialog konfirmasi"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-600">{confirmDelete.description}</p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={confirmDeleteBusy}
                onClick={() => setConfirmDelete(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={confirmDeleteBusy}
                onClick={async () => {
                  setConfirmDeleteBusy(true);
                  setFeedback(null);
                  try {
                    await confirmDelete.onConfirm();
                    setConfirmDelete(null);
                  } catch (err) {
                    setConfirmDelete(null);
                    setFeedback({
                      type: 'error',
                      text: err instanceof Error ? err.message : 'Gagal memproses tindakan.',
                    });
                  } finally {
                    setConfirmDeleteBusy(false);
                  }
                }}
                className={`rounded-lg px-4 py-2 text-xs font-bold text-white disabled:opacity-60 ${
                  confirmDelete.tone === 'warning'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {confirmDeleteBusy ? confirmDelete.busyLabel || 'Menghapus...' : confirmDelete.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
};
