import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Bell,
  CalendarCheck,
  Camera,
  Check,
  CheckCheck,
  CheckCircle2,
  ClipboardList,
  Copy,
  CreditCard,
  ExternalLink,
  Eye,
  FileBadge2,
  LayoutDashboard,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { apiFetch, apiFetchBlobUrl, formatDateOnly, formatDateTime, formatRupiah } from '../lib/api';
import { hideMidtransSnap, loadMidtransSnap, payWithMidtransSnap } from '../lib/midtransSnap';
import type {
  ApplicantRoute,
  AppNotification,
  AuthUser,
  ExamParticipant,
  Major,
  MidtransClientMeta,
  ParentData,
  Payment,
  PaymentLog,
  PpdbPeriod,
  Registration,
  RegistrationReceipt,
  StudentData,
  StudentDocument,
  StudentProfile,
  VerificationLog,
} from '../types';
import { DashboardLayout, type SidebarNavItem } from './DashboardLayout';
import { PrivateDocViewer } from './PrivateDocViewer';
import { ReceiptCanvas } from './ReceiptCanvas';
import { StatusBadge } from './StatusBadge';

interface ApplicantPortalProps {
  user: AuthUser;
  route: ApplicantRoute;
  onSelectRoute: (route: ApplicantRoute) => void;
  onGoPublic: () => void;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
}

interface DashboardPayload {
  activePeriod: PpdbPeriod | null;
  profile: StudentProfile | null;
  registration: Registration | null;
  studentData: StudentData | null;
  parentData: ParentData | null;
  documents: StudentDocument[];
  verifications: VerificationLog[];
  payment: Payment | null;
  receipt: RegistrationReceipt | null;
  examParticipant: ExamParticipant | null;
  announcementOpen: boolean;
  selectionResult: { result_status: string; announcement_note: string | null; published_at: string | null } | null;
  unreadNotifications: number;
}

const DOC_META: Array<{ type: StudentDocument['document_type']; label: string; hint: string }> = [
  { type: 'kk', label: 'Kartu Keluarga (KK)', hint: 'PDF, JPG, atau PNG · Maksimal 3 MB' },
  { type: 'akta_kelahiran', label: 'Akta Kelahiran', hint: 'PDF, JPG, atau PNG · Maksimal 3 MB' },
  { type: 'ijazah_skl', label: 'Ijazah / SKL SMP/MTs', hint: 'PDF, JPG, atau PNG · Maksimal 3 MB' },
  { type: 'pas_foto', label: 'Pas Foto Terbaru 3×4', hint: 'Format JPG atau PNG · Maksimal 3 MB' },
];

export const ApplicantPortal: React.FC<ApplicantPortalProps> = ({
  user,
  route,
  onSelectRoute,
  onGoPublic,
  onLogout,
  onUserUpdated,
}) => {
  const [dash, setDash] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ id: number; title: string; mimeType: string } | null>(null);

  // Registration form states
  const [formStep, setFormStep] = useState<number>(1);
  const [majors, setMajors] = useState<Major[]>([]);
  const [personalForm, setPersonalForm] = useState<StudentData>({
    nik: '',
    kk_number: '',
    nisn: '',
    full_name: user.name,
    birth_place: '',
    birth_date: '',
    gender: 'L',
    religion: 'Islam',
    phone: user.phone || '',
    address: '',
    postal_code: '',
    previous_school: '',
    graduation_year: new Date().getFullYear(),
  });
  const [parentForm, setParentForm] = useState<ParentData>({
    father_name: '',
    father_nik: '',
    father_occupation: '',
    father_phone: '',
    father_income: '',
    mother_name: '',
    mother_nik: '',
    mother_occupation: '',
    mother_phone: '',
    mother_income: '',
    guardian_name: '',
    guardian_relation: '',
    guardian_phone: '',
    parent_address: '',
  });
  const [selectedMajorId, setSelectedMajorId] = useState<number | null>(null);
  const [uploadingDocType, setUploadingDocType] = useState<string | null>(null);
  const [savingStep, setSavingStep] = useState(false);

  // Profile form states
  const [profName, setProfName] = useState(user.name);
  const [profPhone, setProfPhone] = useState(user.phone || '');
  const [profWa, setProfWa] = useState('');
  const [profAddress, setProfAddress] = useState('');
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);

  // Payment states
  const [selectedBank, setSelectedBank] = useState<'BRI' | 'BNI' | 'MANDIRI' | 'BCA'>('BRI');
  const [selectedMtChannel, setSelectedMtChannel] = useState<'BCA' | 'BNI' | 'BRI' | 'MANDIRI' | 'PERMATA' | 'QRIS'>('BCA');
  const [paymentDetail, setPaymentDetail] = useState<{
    payment: Payment | null;
    logs: PaymentLog[];
    allowSimulation: boolean;
    midtrans?: MidtransClientMeta;
  } | null>(null);
  const [copiedVa, setCopiedVa] = useState(false);
  const [syncingPayment, setSyncingPayment] = useState(false);
  const [openingSnap, setOpeningSnap] = useState(false);

  // Receipt state
  const [receiptData, setReceiptData] = useState<{
    activePeriod: PpdbPeriod;
    registration: Registration;
    studentData: StudentData;
    payment: Payment;
    receipt: RegistrationReceipt;
    pasFoto: { id: number; mime_type: string } | null;
  } | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  // Exam state
  const [examData, setExamData] = useState<{
    hasReceipt: boolean;
    exam: ExamParticipant | null;
  } | null>(null);

  // Selection result state
  const [selectionData, setSelectionData] = useState<{
    activePeriod: PpdbPeriod | null;
    visible: boolean;
    announcement: { status: string; announce_at: string | null; published_at: string | null; notes: string | null } | null;
    registration: { id: number; registration_code: string | null; status: string; student_name: string; major_name: string | null; major_code: string | null } | null;
    result: { result_status: string; announcement_note: string | null; published_at: string | null } | null;
  } | null>(null);

  // Notifications state
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<DashboardPayload>('/api/applicant/dashboard');
      setDash(data);
      setProfName(user.name);
      setProfPhone(user.phone || data.profile?.phone_number || '');
      setProfWa(data.profile?.whatsapp_number || '');
      setProfAddress(data.profile?.address_summary || '');
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat dashboard.' });
    } finally {
      setLoading(false);
    }
  }, [user.name, user.phone]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // Load private avatar blob URL when avatar_path changes
  useEffect(() => {
    let active = true;
    let currentBlobUrl: string | null = null;
    const avatarPath = dash?.profile?.avatar_path;

    if (!avatarPath) {
      setAvatarUrl(null);
      return;
    }

    apiFetchBlobUrl(`/api/applicant/profile/avatar?v=${encodeURIComponent(avatarPath)}`)
      .then(({ blobUrl }) => {
        if (!active) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        currentBlobUrl = blobUrl;
        setAvatarUrl(blobUrl);
      })
      .catch(() => {
        if (active) setAvatarUrl(null);
      });

    return () => {
      active = false;
      if (currentBlobUrl) URL.revokeObjectURL(currentBlobUrl);
    };
  }, [dash?.profile?.avatar_path]);

  // Load route-specific data
  useEffect(() => {
    setFeedback(null);

    if (route === 'form') {
      apiFetch<{
        registration: Registration;
        studentData: StudentData | null;
        parentData: ParentData | null;
        majors: Major[];
      }>('/api/applicant/registration')
        .then((res) => {
          setMajors(res.majors);
          if (res.studentData) {
            setPersonalForm({
              ...res.studentData,
              kk_number: res.studentData.kk_number || '',
              postal_code: res.studentData.postal_code || '',
            });
          }
          if (res.parentData) {
            setParentForm({
              ...res.parentData,
              father_nik: res.parentData.father_nik || '',
              father_occupation: res.parentData.father_occupation || '',
              father_phone: res.parentData.father_phone || '',
              father_income: res.parentData.father_income || '',
              mother_nik: res.parentData.mother_nik || '',
              mother_occupation: res.parentData.mother_occupation || '',
              mother_phone: res.parentData.mother_phone || '',
              mother_income: res.parentData.mother_income || '',
              guardian_name: res.parentData.guardian_name || '',
              guardian_relation: res.parentData.guardian_relation || '',
              guardian_phone: res.parentData.guardian_phone || '',
            });
          }
          setSelectedMajorId(res.registration.major_id);
          setFormStep(Math.min(Math.max(res.registration.current_step || 1, 1), 5));
        })
        .catch((err) => {
          setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat formulir.' });
        });
    } else if (route === 'payment') {
      apiFetch<{ payment: Payment | null; logs: PaymentLog[]; allowSimulation: boolean; midtrans?: MidtransClientMeta }>(
        '/api/applicant/payment'
      )
        .then(setPaymentDetail)
        .catch((err) => setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat pembayaran.' }));
    } else if (route === 'receipt') {
      setReceiptError(null);
      apiFetch<typeof receiptData>('/api/applicant/receipt')
        .then(setReceiptData)
        .catch((err) => setReceiptError(err instanceof Error ? err.message : 'Bukti pendaftaran belum tersedia.'));
    } else if (route === 'exam') {
      apiFetch<{ hasReceipt: boolean; exam: ExamParticipant | null }>('/api/applicant/exam')
        .then(setExamData)
        .catch((err) => setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat info tes.' }));
    } else if (route === 'selection') {
      apiFetch<typeof selectionData>('/api/applicant/selection')
        .then(setSelectionData)
        .catch((err) => setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat hasil seleksi.' }));
    } else if (route === 'notifications') {
      apiFetch<{ notifications: AppNotification[] }>('/api/applicant/notifications')
        .then((res) => setNotifications(res.notifications))
        .catch((err) => setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memuat notifikasi.' }));
    }
  }, [route]);

  // Preload Midtrans Snap.js when viewing payment page, and ensure popup is closed when navigating away
  useEffect(() => {
    if (route !== 'payment') {
      hideMidtransSnap();
      return;
    }
    const mt = paymentDetail?.midtrans;
    if (mt?.configured && mt.clientKey && mt.snapJsUrl) {
      loadMidtransSnap(mt.snapJsUrl, mt.clientKey).catch(() => {
        // Handled cleanly when user triggers payment
      });
    }
    return () => {
      hideMidtransSnap();
    };
  }, [route, paymentDetail?.midtrans?.configured, paymentDetail?.midtrans?.clientKey, paymentDetail?.midtrans?.snapJsUrl]);

  const navItems: SidebarNavItem[] = [
    { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
    { id: 'profile', label: 'Profil & Akun', Icon: User },
    { id: 'form', label: 'Formulir Pendaftaran', Icon: ClipboardList },
    { id: 'verification', label: 'Status Verifikasi', Icon: CheckCircle2 },
    { id: 'payment', label: 'Pembayaran PPDB', Icon: CreditCard },
    { id: 'receipt', label: 'Bukti Pendaftaran', Icon: FileBadge2 },
    { id: 'exam', label: 'Jadwal Tes Offline', Icon: CalendarCheck },
    { id: 'selection', label: 'Hasil Seleksi', Icon: Award },
    {
      id: 'notifications',
      label: 'Notifikasi',
      Icon: Bell,
      badgeCount: dash?.unreadNotifications || 0,
    },
  ];

  const reg = dash?.registration ?? null;
  const isEditable = !reg || reg.status === 'draft' || reg.status === 'revision';

  const handleSavePersonal = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSavingStep(true);
    try {
      await apiFetch('/api/applicant/registration/personal', {
        method: 'PUT',
        body: JSON.stringify(personalForm),
      });
      await loadDashboard();
      setFormStep(2);
      setFeedback({ type: 'success', text: 'Data diri tersimpan. Lanjutkan ke Data Orang Tua/Wali.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan data diri.' });
    } finally {
      setSavingStep(false);
    }
  };

  const handleSaveParent = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSavingStep(true);
    try {
      await apiFetch('/api/applicant/registration/parent', {
        method: 'PUT',
        body: JSON.stringify(parentForm),
      });
      await loadDashboard();
      setFormStep(3);
      setFeedback({ type: 'success', text: 'Data orang tua tersimpan. Pilih jurusan yang diminati.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan data orang tua.' });
    } finally {
      setSavingStep(false);
    }
  };

  const handleSaveMajor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMajorId) {
      setFeedback({ type: 'error', text: 'Pilih salah satu program keahlian terlebih dahulu.' });
      return;
    }
    setFeedback(null);
    setSavingStep(true);
    try {
      await apiFetch('/api/applicant/registration/major', {
        method: 'PUT',
        body: JSON.stringify({ major_id: selectedMajorId }),
      });
      await loadDashboard();
      setFormStep(4);
      setFeedback({ type: 'success', text: 'Pilihan jurusan tersimpan. Silakan unggah 4 dokumen wajib.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menyimpan jurusan.' });
    } finally {
      setSavingStep(false);
    }
  };

  const handleUploadDoc = async (docType: StudentDocument['document_type'], file: File | null) => {
    if (!file) return;
    setFeedback(null);
    setUploadingDocType(docType);
    try {
      const fd = new FormData();
      fd.append('document_type', docType);
      fd.append('file', file);
      await apiFetch('/api/applicant/registration/documents', {
        method: 'POST',
        body: fd,
      });
      await loadDashboard();
      setFeedback({ type: 'success', text: `Berkas ${docType.toUpperCase()} berhasil diunggah.` });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal mengunggah dokumen.' });
    } finally {
      setUploadingDocType(null);
    }
  };

  const handleFinalSubmit = async () => {
    setFeedback(null);
    setSavingStep(true);
    try {
      const res = await apiFetch<{ message: string; registration_code: string }>('/api/applicant/registration/submit', {
        method: 'POST',
      });
      await loadDashboard();
      setFeedback({
        type: 'success',
        text: `${res.message} Kode Pendaftaran Anda: ${res.registration_code}`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal mengirim pendaftaran.' });
    } finally {
      setSavingStep(false);
    }
  };

  const refreshPaymentDetail = async () => {
    const updated = await apiFetch<{
      payment: Payment | null;
      logs: PaymentLog[];
      allowSimulation: boolean;
      midtrans?: MidtransClientMeta;
    }>('/api/applicant/payment');
    setPaymentDetail(updated);
    return updated;
  };

  const handleSyncMidtrans = async (paymentId: number, silent = false) => {
    setSyncingPayment(true);
    try {
      const res = await apiFetch<{ message: string; payment: Payment }>('/api/applicant/payment/midtrans/sync', {
        method: 'POST',
        body: JSON.stringify({ payment_id: paymentId }),
      });
      await refreshPaymentDetail();
      await loadDashboard();
      if (!silent) {
        setFeedback({ type: 'success', text: res.message });
      }
    } catch (err) {
      if (!silent) {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Gagal memeriksa status Midtrans.',
        });
      }
    } finally {
      setSyncingPayment(false);
    }
  };

  const openSnapPopup = async (snapToken: string, paymentId: number, mtMeta: MidtransClientMeta) => {
    if (!mtMeta.clientKey) {
      setFeedback({ type: 'error', text: 'Client Key Midtrans belum tersedia.' });
      return;
    }
    if (openingSnap) return;

    setOpeningSnap(true);
    try {
      await payWithMidtransSnap(mtMeta.snapJsUrl, mtMeta.clientKey, snapToken, {
        onSuccess: () => {
          handleSyncMidtrans(paymentId);
        },
        onPending: () => {
          handleSyncMidtrans(paymentId);
        },
        onError: () => {
          setFeedback({
            type: 'error',
            text: 'Proses pembayaran Midtrans mengalami kendala. Silakan coba lagi, buka halaman Midtrans di tab baru, atau periksa status transaksi.',
          });
        },
        onClose: () => {
          handleSyncMidtrans(paymentId, true);
        },
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `${err.message} Jika pop-up terblokir browser, gunakan tombol "Buka Halaman Pembayaran".`
            : 'Gagal membuka pop-up Midtrans Snap. Gunakan tombol "Buka Halaman Pembayaran" di bawah.',
      });
    } finally {
      setOpeningSnap(false);
    }
  };

  const handlePayWithMidtrans = async (forceNew = false) => {
    setFeedback(null);
    setSavingStep(true);
    try {
      const res = await apiFetch<{ message: string; payment: Payment }>('/api/applicant/payment/midtrans/snap', {
        method: 'POST',
        body: JSON.stringify({ channel: selectedMtChannel, force_new: forceNew }),
      });
      const updated = await refreshPaymentDetail();
      await loadDashboard();
      if (res.payment?.snap_token && updated.midtrans?.configured) {
        await openSnapPopup(res.payment.snap_token, res.payment.id, updated.midtrans);
      } else {
        setFeedback({ type: 'success', text: res.message });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memulai pembayaran Midtrans Sandbox.',
      });
    } finally {
      setSavingStep(false);
    }
  };

  const handleCreateVa = async () => {
    setFeedback(null);
    setSavingStep(true);
    try {
      const res = await apiFetch<{ message: string; payment: Payment }>('/api/applicant/payment/va', {
        method: 'POST',
        body: JSON.stringify({ bank_code: selectedBank }),
      });
      await refreshPaymentDetail();
      await loadDashboard();
      setFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal membuat Virtual Account.' });
    } finally {
      setSavingStep(false);
    }
  };

  const handleSimulatePayment = async () => {
    if (!paymentDetail?.payment) return;
    setFeedback(null);
    setSavingStep(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/applicant/payment/simulate', {
        method: 'POST',
        body: JSON.stringify({ payment_id: paymentDetail.payment.id }),
      });
      await refreshPaymentDetail();
      await loadDashboard();
      setFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Simulasi gagal.' });
    } finally {
      setSavingStep(false);
    }
  };

  const handleUploadAvatar = async (file: File | null) => {
    if (!file) return;
    setFeedback(null);
    setAvatarUploading(true);
    try {
      const formData = new FormData();
      formData.append('avatar', file);
      const res = await apiFetch<{ message: string; profile: StudentProfile }>('/api/applicant/profile/avatar', {
        method: 'POST',
        body: formData,
      });
      setDash((prev) => (prev ? { ...prev, profile: res.profile } : prev));
      setFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal mengunggah foto profil.' });
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleDeleteAvatar = async () => {
    setFeedback(null);
    setAvatarUploading(true);
    try {
      const res = await apiFetch<{ message: string; profile: StudentProfile }>('/api/applicant/profile/avatar', {
        method: 'DELETE',
      });
      setDash((prev) => (prev ? { ...prev, profile: res.profile } : prev));
      setFeedback({ type: 'success', text: res.message });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal menghapus foto profil.' });
    } finally {
      setAvatarUploading(false);
    }
  };

  return (
    <DashboardLayout
      user={user}
      portalLabel="Portal Calon Siswa"
      navItems={navItems}
      activeRoute={route}
      onSelectRoute={(id) => onSelectRoute(id as ApplicantRoute)}
      onGoPublic={onGoPublic}
      onLogout={onLogout}
      unreadNotifications={dash?.unreadNotifications || 0}
      onOpenNotifications={() => onSelectRoute('notifications')}
    >
      {feedback && (
        <div
          className={`mb-5 rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {loading && !dash ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Memuat data portal pendaftar...
        </div>
      ) : (
        <>
          {/* ==================== DASHBOARD ==================== */}
          {route === 'dashboard' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6">
                <div>
                  <p className="text-xs font-bold tracking-wider text-navy-700 uppercase">
                    {dash?.activePeriod ? `${dash.activePeriod.name} · TA ${dash.activePeriod.academic_year}` : 'PPDB SMKS Global Prima Islamic School'}
                  </p>
                  <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
                    Selamat Datang, {user.name}
                  </h1>
                  <p className="mt-1 text-sm text-slate-600">
                    Kode Pendaftaran:{' '}
                    <span className="font-mono font-bold text-navy-900">
                      {reg?.registration_code || 'Belum diterbitkan (selesaikan pengiriman formulir)'}
                    </span>
                  </p>
                </div>

                {!reg || isEditable ? (
                  <button
                    type="button"
                    onClick={() => onSelectRoute('form')}
                    className="rounded-lg bg-navy-800 px-5 py-2.5 text-sm font-bold text-white hover:bg-navy-900"
                  >
                    {reg?.status === 'revision' ? 'Perbaiki Revisi Formulir' : 'Lanjutkan Formulir'}
                  </button>
                ) : reg.status === 'approved' && dash?.payment?.status !== 'paid' ? (
                  <button
                    type="button"
                    onClick={() => onSelectRoute('payment')}
                    className="rounded-lg bg-gold-500 px-5 py-2.5 text-sm font-bold text-navy-900 hover:bg-gold-400"
                  >
                    Bayar Biaya Pendaftaran
                  </button>
                ) : dash?.receipt ? (
                  <button
                    type="button"
                    onClick={() => onSelectRoute('receipt')}
                    className="rounded-lg bg-navy-800 px-5 py-2.5 text-sm font-bold text-white hover:bg-navy-900"
                  >
                    Unduh Kartu Bukti
                  </button>
                ) : null}
              </div>

              {/* 5-Step Progress Indicator */}
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="text-sm font-bold text-slate-900">Progres Pengisian Formulir Pendaftaran</h2>
                <div className="mt-4 grid gap-3 sm:grid-cols-5">
                  {[
                    { step: 1, label: 'Data Diri', done: Boolean(dash?.studentData) },
                    { step: 2, label: 'Data Orang Tua', done: Boolean(dash?.parentData) },
                    { step: 3, label: 'Pilih Jurusan', done: Boolean(reg?.major_id) },
                    { step: 4, label: 'Upload 4 Berkas', done: (dash?.documents.length || 0) >= 4 },
                    { step: 5, label: 'Review & Kirim', done: Boolean(reg && reg.status !== 'draft') },
                  ].map((item) => (
                    <div
                      key={item.step}
                      className={`rounded-lg border p-3.5 ${
                        item.done ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs font-bold text-slate-500">0{item.step}</span>
                        {item.done && <Check className="h-4 w-4 text-emerald-700" />}
                      </div>
                      <p className="mt-2 text-xs font-bold text-slate-900">{item.label}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* 3 Separated Status Cards */}
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-bold text-slate-500 uppercase">1. Status Pendaftaran</p>
                  <div className="mt-3">
                    <StatusBadge status={reg?.status || 'draft'} />
                  </div>
                  <p className="mt-2 text-xs text-slate-600">
                    Jurusan: <strong className="text-slate-900">{reg?.major_name || 'Belum dipilih'}</strong>
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-bold text-slate-500 uppercase">2. Status Pembayaran VA</p>
                  <div className="mt-3">
                    <StatusBadge status={dash?.payment?.status || 'unpaid'} />
                  </div>
                  <p className="mt-2 text-xs text-slate-600 tabular-nums">
                    Nominal:{' '}
                    <strong className="font-mono text-slate-900">
                      {formatRupiah(dash?.payment?.amount ?? dash?.activePeriod?.registration_fee ?? 0)}
                    </strong>
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-bold text-slate-500 uppercase">3. Status Tes Offline</p>
                  <div className="mt-3">
                    <StatusBadge status={dash?.examParticipant?.status || 'not_scheduled'} />
                  </div>
                  <p className="mt-2 text-xs text-slate-600">
                    {dash?.examParticipant
                      ? `${dash.examParticipant.exam_date} · Kursi ${dash.examParticipant.seat_number}`
                      : 'Menunggu penjadwalan setelah bukti terbit'}
                  </p>
                </div>
              </div>

              {dash?.announcementOpen && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-navy-200 bg-navy-50 p-5">
                  <div>
                    <p className="text-xs font-bold text-navy-800 uppercase">Pengumuman Hasil Seleksi Telah Dibuka</p>
                    <p className="mt-1 text-sm text-slate-700">
                      Panitia PPDB telah mempublikasikan hasil kelulusan peserta. Cek status kelulusan Anda sekarang.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectRoute('selection')}
                    className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                  >
                    Lihat Hasil Seleksi
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ==================== PROFILE & PASSWORD ==================== */}
          {route === 'profile' && (
            <div className="space-y-6">
              {/* Foto Profil Card */}
              <div className="flex flex-wrap items-center justify-between gap-5 rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex items-center gap-4 sm:gap-5">
                  <div className="relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200 bg-slate-100 sm:h-24 sm:w-24">
                    {avatarUrl ? (
                      <img
                        src={avatarUrl}
                        alt={`Foto profil ${user.name}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center text-slate-400">
                        <User className="h-9 w-9" aria-hidden="true" />
                      </div>
                    )}
                  </div>

                  <div>
                    <p className="text-xs font-bold tracking-wider text-navy-700 uppercase">Foto Profil Akun</p>
                    <h2 className="mt-1 text-lg font-bold text-slate-900">{user.name}</h2>
                    <p className="text-xs text-slate-500">{user.email}</p>
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Format JPG, PNG, atau WEBP · Maksimal 3 MB
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900">
                    <Camera className="h-4 w-4" />
                    {avatarUploading
                      ? 'Mengunggah...'
                      : dash?.profile?.avatar_path
                      ? 'Ganti Foto Profil'
                      : 'Unggah Foto Profil'}
                    <input
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                      className="hidden"
                      disabled={avatarUploading}
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        handleUploadAvatar(file);
                        e.target.value = '';
                      }}
                    />
                  </label>

                  {dash?.profile?.avatar_path && (
                    <button
                      type="button"
                      disabled={avatarUploading}
                      onClick={handleDeleteAvatar}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Hapus Foto
                    </button>
                  )}
                </div>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setFeedback(null);
                  try {
                    const res = await apiFetch<{ message: string; user: AuthUser }>('/api/applicant/profile', {
                      method: 'PUT',
                      body: JSON.stringify({
                        name: profName,
                        phone: profPhone,
                        whatsapp_number: profWa,
                        address_summary: profAddress,
                      }),
                    });
                    onUserUpdated(res.user);
                    await loadDashboard();
                    setFeedback({ type: 'success', text: res.message });
                  } catch (err) {
                    setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal memperbarui profil.' });
                  }
                }}
                className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
              >
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Informasi Akun Pendaftar</h2>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Lengkap</label>
                  <input
                    type="text"
                    required
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Email</label>
                  <input
                    type="email"
                    disabled
                    value={user.email}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-500"
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nomor HP</label>
                    <input
                      type="text"
                      required
                      value={profPhone}
                      onChange={(e) => setProfPhone(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nomor WhatsApp</label>
                    <input
                      type="text"
                      value={profWa}
                      onChange={(e) => setProfWa(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Ringkasan Alamat</label>
                  <textarea
                    rows={2}
                    value={profAddress}
                    onChange={(e) => setProfAddress(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                >
                  Simpan Perubahan Profil
                </button>
              </form>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setFeedback(null);
                  try {
                    const res = await apiFetch<{ message: string }>('/api/applicant/password', {
                      method: 'PUT',
                      body: JSON.stringify({ current_password: curPass, new_password: newPass }),
                    });
                    setCurPass('');
                    setNewPass('');
                    setFeedback({ type: 'success', text: res.message });
                  } catch (err) {
                    setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Gagal mengubah password.' });
                  }
                }}
                className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
              >
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Ubah Password Akun</h2>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Password Saat Ini</label>
                  <input
                    type="password"
                    required
                    value={curPass}
                    onChange={(e) => setCurPass(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Password Baru (min. 8 karakter)</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
                >
                  Perbarui Password
                </button>
              </form>
              </div>
            </div>
          )}

          {/* ==================== MULTI-STEP FORM (STEPS 1-5) ==================== */}
          {route === 'form' && (
            <div className="space-y-6">
              {!isEditable && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  Formulir telah dikirim (<StatusBadge status={reg?.status} />) dan dikunci selama proses seleksi. Perubahan
                  hanya dibuka apabila panitia meminta revisi.
                </div>
              )}

              {/* Stepper Progress Bar + Tabs */}
              {(() => {
                const formSteps = [
                  { id: 1, title: '1. Data Diri', label: 'Data Diri', done: Boolean(dash?.studentData) },
                  { id: 2, title: '2. Orang Tua', label: 'Orang Tua', done: Boolean(dash?.parentData) },
                  { id: 3, title: '3. Jurusan', label: 'Jurusan', done: Boolean(reg?.major_id) },
                  { id: 4, title: '4. Dokumen', label: 'Dokumen', done: (dash?.documents.length || 0) >= 4 },
                  { id: 5, title: '5. Review & Kirim', label: 'Review & Kirim', done: Boolean(reg && reg.status !== 'draft') },
                ];
                const activeMeta = formSteps.find((s) => s.id === formStep) || formSteps[0];
                const progressPct = Math.round((formStep / formSteps.length) * 100);
                return (
                  <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-800">
                          Progres Pengisian Formulir · Langkah {formStep} dari {formSteps.length} ({activeMeta.label})
                        </span>
                        <span className="tabular-nums font-bold text-amber-700">{progressPct}%</span>
                      </div>
                      <div
                        className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
                        role="progressbar"
                        aria-valuenow={progressPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label="Progres langkah formulir pendaftaran"
                      >
                        <div
                          className="h-full rounded-full bg-gold-500 transition-all duration-300"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {formSteps.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setFormStep(s.id)}
                          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
                            formStep === s.id
                              ? 'bg-navy-800 text-white ring-2 ring-gold-400'
                              : s.done
                              ? 'bg-amber-50 text-slate-800 hover:bg-amber-100'
                              : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {s.done && (
                            <Check
                              className={`h-3.5 w-3.5 shrink-0 ${
                                formStep === s.id ? 'text-gold-400' : 'text-amber-600'
                              }`}
                            />
                          )}
                          <span>{s.title}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* Step 1: Data Diri */}
              {formStep === 1 && (
                <form onSubmit={handleSavePersonal} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
                  <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Langkah 1 — Data Diri Calon Siswa</h2>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
                      <div>
                        <label className="block text-[13px] sm:text-sm font-medium text-slate-700">NIK (16 Digit)</label>
                        <input
                          type="text"
                          required
                          minLength={16}
                          maxLength={16}
                          inputMode="numeric"
                          disabled={!isEditable}
                          value={personalForm.nik}
                          onChange={(e) => setPersonalForm({ ...personalForm, nik: e.target.value.replace(/\D/g, '') })}
                          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] sm:text-sm font-medium text-slate-700">No. Kartu Keluarga (16 Digit)</label>
                        <input
                          type="text"
                          required
                          minLength={16}
                          maxLength={16}
                          inputMode="numeric"
                          disabled={!isEditable}
                          placeholder="16 digit angka"
                          value={personalForm.kk_number}
                          onChange={(e) => setPersonalForm({ ...personalForm, kk_number: e.target.value.replace(/\D/g, '') })}
                          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] sm:text-sm font-medium text-slate-700">NISN (10 Digit)</label>
                        <input
                          type="text"
                          required
                          minLength={10}
                          maxLength={10}
                          inputMode="numeric"
                          disabled={!isEditable}
                          value={personalForm.nisn}
                          onChange={(e) => setPersonalForm({ ...personalForm, nisn: e.target.value.replace(/\D/g, '') })}
                          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                        />
                      </div>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Lengkap (Sesuai Ijazah/Akta)</label>
                      <input
                        type="text"
                        required
                        disabled={!isEditable}
                        value={personalForm.full_name}
                        onChange={(e) => setPersonalForm({ ...personalForm, full_name: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Tempat Lahir</label>
                      <input
                        type="text"
                        required
                        disabled={!isEditable}
                        value={personalForm.birth_place}
                        onChange={(e) => setPersonalForm({ ...personalForm, birth_place: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Tanggal Lahir</label>
                      <input
                        type="date"
                        required
                        disabled={!isEditable}
                        value={personalForm.birth_date}
                        onChange={(e) => setPersonalForm({ ...personalForm, birth_date: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Jenis Kelamin</label>
                      <select
                        disabled={!isEditable}
                        value={personalForm.gender}
                        onChange={(e) => setPersonalForm({ ...personalForm, gender: e.target.value as 'L' | 'P' })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      >
                        <option value="L">Laki-laki</option>
                        <option value="P">Perempuan</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Agama</label>
                      <select
                        disabled={!isEditable}
                        value={personalForm.religion}
                        onChange={(e) => setPersonalForm({ ...personalForm, religion: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      >
                        {['Islam', 'Kristen', 'Katolik', 'Hindu', 'Buddha', 'Konghucu'].map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nomor HP Aktif</label>
                      <input
                        type="text"
                        required
                        disabled={!isEditable}
                        value={personalForm.phone}
                        onChange={(e) => setPersonalForm({ ...personalForm, phone: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Kode Pos</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={personalForm.postal_code}
                        onChange={(e) => setPersonalForm({ ...personalForm, postal_code: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Alamat Lengkap Domisili</label>
                      <textarea
                        rows={2}
                        required
                        disabled={!isEditable}
                        value={personalForm.address}
                        onChange={(e) => setPersonalForm({ ...personalForm, address: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Asal Sekolah (SMP/MTs)</label>
                      <input
                        type="text"
                        required
                        disabled={!isEditable}
                        value={personalForm.previous_school}
                        onChange={(e) => setPersonalForm({ ...personalForm, previous_school: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Tahun Lulus</label>
                      <input
                        type="number"
                        required
                        min={2018}
                        max={2030}
                        disabled={!isEditable}
                        value={personalForm.graduation_year}
                        onChange={(e) => setPersonalForm({ ...personalForm, graduation_year: Number(e.target.value) })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                  </div>
                  {isEditable && (
                    <div className="flex justify-end pt-2">
                      <button
                        type="submit"
                        disabled={savingStep}
                        className="rounded-lg bg-navy-800 px-5 py-2.5 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                      >
                        {savingStep ? 'Menyimpan...' : 'Simpan & Lanjut Langkah 2'}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {/* Step 2: Data Orang Tua / Wali */}
              {formStep === 2 && (
                <form onSubmit={handleSaveParent} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
                  <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Langkah 2 — Data Orang Tua / Wali</h2>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Ayah Kandung</label>
                      <input
                        type="text"
                        required
                        disabled={!isEditable}
                        value={parentForm.father_name}
                        onChange={(e) => setParentForm({ ...parentForm, father_name: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">NIK Ayah (16 Digit)</label>
                      <input
                        type="text"
                        required
                        minLength={16}
                        maxLength={16}
                        inputMode="numeric"
                        disabled={!isEditable}
                        placeholder="16 digit angka"
                        value={parentForm.father_nik}
                        onChange={(e) => setParentForm({ ...parentForm, father_nik: e.target.value.replace(/\D/g, '') })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Pekerjaan Ayah</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={parentForm.father_occupation}
                        onChange={(e) => setParentForm({ ...parentForm, father_occupation: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">No. HP Ayah</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={parentForm.father_phone}
                        onChange={(e) => setParentForm({ ...parentForm, father_phone: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Penghasilan Ayah / Bulan</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        placeholder="cth. Rp 3.000.000 - Rp 5.000.000"
                        value={parentForm.father_income}
                        onChange={(e) => setParentForm({ ...parentForm, father_income: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Ibu Kandung</label>
                      <input
                        type="text"
                        required
                        disabled={!isEditable}
                        value={parentForm.mother_name}
                        onChange={(e) => setParentForm({ ...parentForm, mother_name: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">NIK Ibu (16 Digit)</label>
                      <input
                        type="text"
                        required
                        minLength={16}
                        maxLength={16}
                        inputMode="numeric"
                        disabled={!isEditable}
                        placeholder="16 digit angka"
                        value={parentForm.mother_nik}
                        onChange={(e) => setParentForm({ ...parentForm, mother_nik: e.target.value.replace(/\D/g, '') })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Pekerjaan Ibu</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={parentForm.mother_occupation}
                        onChange={(e) => setParentForm({ ...parentForm, mother_occupation: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">No. HP Ibu</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={parentForm.mother_phone}
                        onChange={(e) => setParentForm({ ...parentForm, mother_phone: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Nama Wali (Opsional)</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={parentForm.guardian_name}
                        onChange={(e) => setParentForm({ ...parentForm, guardian_name: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[13px] sm:text-sm font-medium text-slate-700">Alamat Orang Tua / Wali</label>
                      <textarea
                        rows={2}
                        required
                        disabled={!isEditable}
                        value={parentForm.parent_address}
                        onChange={(e) => setParentForm({ ...parentForm, parent_address: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                      />
                    </div>
                  </div>
                  {isEditable && (
                    <div className="flex justify-end pt-2">
                      <button
                        type="submit"
                        disabled={savingStep}
                        className="rounded-lg bg-navy-800 px-5 py-2.5 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                      >
                        {savingStep ? 'Menyimpan...' : 'Simpan & Lanjut Langkah 3'}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {/* Step 3: Major Selection */}
              {formStep === 3 && (
                <form onSubmit={handleSaveMajor} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
                  <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Langkah 3 — Pemilihan Kompetensi Keahlian (Jurusan)</h2>
                  <div className="grid gap-4 md:grid-cols-3">
                    {majors.map((m) => {
                      const active = selectedMajorId === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          disabled={!isEditable}
                          onClick={() => setSelectedMajorId(m.id)}
                          className={`rounded-xl border p-4 text-left transition-colors ${
                            active
                              ? 'border-navy-800 bg-navy-50 ring-1 ring-navy-800'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          } disabled:opacity-75`}
                        >
                          <div className="flex items-center justify-between text-xs font-bold">
                            <span className="font-mono text-navy-800">{m.code}</span>
                            <span className="tabular-nums text-slate-500">Kuota: {m.quota}</span>
                          </div>
                          <p className="mt-2 text-sm font-bold text-slate-900">{m.name}</p>
                          <p className="mt-1 text-xs text-slate-600">{m.description}</p>
                        </button>
                      );
                    })}
                  </div>
                  {isEditable && (
                    <div className="flex justify-end pt-2">
                      <button
                        type="submit"
                        disabled={savingStep}
                        className="rounded-lg bg-navy-800 px-5 py-2.5 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                      >
                        {savingStep ? 'Menyimpan...' : 'Simpan & Lanjut Langkah 4'}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {/* Step 4: Document Upload */}
              {formStep === 4 && (
                <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Langkah 4 — Unggah Dokumen ke Penyimpanan Privat</h2>
                      <p className="text-xs text-slate-500">
                        Berkas hanya dapat diakses oleh Anda dan panitia verifikator terautentikasi.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFormStep(5)}
                      className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                    >
                      Lanjut Review & Kirim
                    </button>
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    {DOC_META.map((docMeta) => {
                      const uploaded = dash?.documents.find((d) => d.document_type === docMeta.type);
                      return (
                        <div key={docMeta.type} className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-bold text-slate-900">{docMeta.label}</p>
                              <p className="text-xs text-slate-500">{docMeta.hint}</p>
                            </div>
                            {uploaded && (
                              <StatusBadge status={uploaded.status === 'pending' ? 'pending_verification' : uploaded.status} />
                            )}
                          </div>

                          {uploaded ? (
                            <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-xs">
                              <p className="truncate font-semibold text-slate-800">{uploaded.original_name}</p>
                              <p className="mt-0.5 text-slate-500 tabular-nums">
                                {(uploaded.file_size / 1024).toFixed(0)} KB · Diunggah {formatDateTime(uploaded.uploaded_at)}
                              </p>
                              {uploaded.admin_note && (
                                <p className="mt-2 font-medium text-amber-700">Catatan Verifikator: {uploaded.admin_note}</p>
                              )}
                              <div className="mt-3 flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewDoc({
                                      id: uploaded.id,
                                      title: docMeta.label,
                                      mimeType: uploaded.mime_type,
                                    })
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                  Pratinjau
                                </button>
                              </div>
                            </div>
                          ) : (
                            <p className="mt-3 text-xs font-medium text-slate-500">Belum ada berkas yang diunggah.</p>
                          )}

                          {isEditable && (
                            <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-navy-200 bg-white px-3 py-1.5 text-xs font-bold text-navy-800 hover:bg-navy-50">
                              <Upload className="h-3.5 w-3.5" />
                              {uploadingDocType === docMeta.type
                                ? 'Mengunggah...'
                                : uploaded
                                ? 'Ganti Berkas'
                                : 'Pilih & Unggah Berkas'}
                              <input
                                type="file"
                                accept={docMeta.type === 'pas_foto' ? '.jpg,.jpeg,.png' : '.pdf,.jpg,.jpeg,.png'}
                                className="hidden"
                                disabled={uploadingDocType !== null}
                                onChange={(e) => {
                                  const file = e.target.files?.[0] || null;
                                  handleUploadDoc(docMeta.type, file);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Step 5: Review & Submit */}
              {formStep === 5 && (
                <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
                  <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Langkah 5 — Review Kelengkapan & Kirim Pendaftaran</h2>

                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="rounded-lg border border-slate-200 p-4 text-sm">
                      <p className="text-xs font-bold text-slate-500 uppercase">Ringkasan Data Siswa</p>
                      {dash?.studentData ? (
                        <dl className="mt-2 space-y-1 text-xs">
                          <div><span className="text-slate-500">Nama:</span> <strong>{dash.studentData.full_name}</strong></div>
                          <div><span className="text-slate-500">NIK / NISN:</span> <span className="font-mono">{dash.studentData.nik} / {dash.studentData.nisn}</span></div>
                          <div><span className="text-slate-500">No. Kartu Keluarga:</span> <span className="font-mono">{dash.studentData.kk_number || '—'}</span></div>
                          <div><span className="text-slate-500">Asal Sekolah:</span> {dash.studentData.previous_school}</div>
                        </dl>
                      ) : (
                        <p className="mt-2 text-xs text-rose-600">Data diri belum dilengkapi.</p>
                      )}
                    </div>

                    <div className="rounded-lg border border-slate-200 p-4 text-sm">
                      <p className="text-xs font-bold text-slate-500 uppercase">Jurusan & Berkas</p>
                      <p className="mt-2 text-xs">
                        Jurusan: <strong>{majors.find((m) => m.id === selectedMajorId)?.name || 'Belum dipilih'}</strong>
                      </p>
                      <p className="mt-1 text-xs tabular-nums">
                        Dokumen diunggah: <strong>{dash?.documents.length || 0} / 4 berkas wajib</strong>
                      </p>
                    </div>
                  </div>

                  {isEditable && (
                    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4">
                      <p className="text-xs text-slate-600">
                        Pastikan seluruh data sesuai dokumen asli sebelum mengirim pendaftaran untuk verifikasi.
                      </p>
                      <button
                        type="button"
                        disabled={savingStep}
                        onClick={handleFinalSubmit}
                        className="rounded-lg bg-gold-500 px-6 py-2.5 text-sm font-bold text-navy-900 hover:bg-gold-400 disabled:opacity-50"
                      >
                        {savingStep ? 'Mengirim...' : 'Kirim Pendaftaran Sekarang'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ==================== VERIFICATION STATUS ==================== */}
          {route === 'verification' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="text-xs font-bold text-slate-500 uppercase">Status Verifikasi Pendaftar</p>
                    <div className="mt-2">
                      <StatusBadge status={reg?.status || 'draft'} />
                    </div>
                    <p className="mt-2 text-xs text-slate-600">
                      Kode Pendaftaran: <span className="font-mono font-bold text-slate-900">{reg?.registration_code || '—'}</span>
                    </p>
                  </div>
                  {reg?.status === 'revision' && (
                    <button
                      type="button"
                      onClick={() => onSelectRoute('form')}
                      className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700"
                    >
                      Perbaiki Berkas / Data Sekarang
                    </button>
                  )}
                  {reg?.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => onSelectRoute('payment')}
                      className="rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900"
                    >
                      Lanjut ke Pembayaran VA
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Status Verifikasi Per Dokumen</h2>
                <div className="mt-4 divide-y divide-slate-200">
                  {DOC_META.map((meta) => {
                    const doc = dash?.documents.find((d) => d.document_type === meta.type);
                    return (
                      <div key={meta.type} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                        <div>
                          <p className="font-semibold text-slate-900">{meta.label}</p>
                          {doc?.admin_note && <p className="text-xs text-amber-700">Catatan: {doc.admin_note}</p>}
                        </div>
                        {doc ? (
                          <StatusBadge status={doc.status === 'pending' ? 'pending_verification' : doc.status} />
                        ) : (
                          <span className="text-xs text-slate-400">Belum diunggah</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Riwayat Pemeriksaan Panitia</h2>
                {dash?.verifications && dash.verifications.length > 0 ? (
                  <div className="mt-4 space-y-3">
                    {dash.verifications.map((v) => (
                      <div key={v.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <StatusBadge status={v.new_status} />
                          <span className="tabular-nums text-slate-500">
                            {formatDateTime(v.verified_at)} · Oleh {v.verifier_name || 'Panitia PPDB'}
                          </span>
                        </div>
                        {v.notes && <p className="mt-2 text-slate-700">{v.notes}</p>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-slate-500">Belum ada catatan pemeriksaan dari panitia.</p>
                )}
              </div>
            </div>
          )}

          {/* ==================== PAYMENT MIDTRANS SANDBOX / VA ==================== */}
          {route === 'payment' && (
            <div className="space-y-6">
              {reg?.status !== 'approved' ? (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
                  <Lock className="mx-auto h-8 w-8 text-slate-400" />
                  <h2 className="mt-3 text-base font-bold text-slate-900">Pembayaran Pendaftaran Belum Dibuka</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Pembayaran hanya dapat diakses setelah berkas pendaftaran Anda dinyatakan Disetujui (Approved) oleh panitia.
                  </p>
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-xs font-bold text-slate-500 uppercase">Tagihan Pendaftaran PPDB</p>
                          <span className="rounded-md bg-navy-50 px-2 py-0.5 text-[11px] font-bold text-navy-800">
                            {paymentDetail?.midtrans?.isProduction ? 'Midtrans Live' : 'Midtrans Sandbox'}
                          </span>
                        </div>
                        <p className="mt-1 tabular-nums font-mono text-2xl font-bold text-navy-900">
                          {formatRupiah(paymentDetail?.payment?.amount ?? dash?.activePeriod?.registration_fee ?? 0)}
                        </p>
                      </div>
                      <StatusBadge status={paymentDetail?.payment?.status || 'unpaid'} />
                    </div>

                    {paymentDetail?.midtrans?.configured ? (
                      <>
                        {(!paymentDetail?.payment ||
                          paymentDetail.payment.status === 'expired' ||
                          paymentDetail.payment.status === 'failed') && (
                          <div className="mt-6 border-t border-slate-200 pt-5">
                            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                              <ShieldCheck className="h-4 w-4 text-navy-700" />
                              <span>Pilih Metode Pembayaran (Midtrans Sandbox)</span>
                            </div>
                            <p className="mt-1 text-xs text-slate-500">
                              Pilih salah satu kanal Virtual Account atau QRIS / GoPay untuk melanjutkan pembayaran di jendela Midtrans.
                            </p>
                            <div className="mt-3 flex flex-wrap gap-2">
                              {(
                                [
                                  { id: 'BCA', label: 'VA BCA' },
                                  { id: 'BNI', label: 'VA BNI' },
                                  { id: 'BRI', label: 'VA BRI' },
                                  { id: 'MANDIRI', label: 'Mandiri Bill' },
                                  { id: 'PERMATA', label: 'VA Permata' },
                                  { id: 'QRIS', label: 'QRIS / GoPay' },
                                ] as const
                              ).map((ch) => (
                                <button
                                  key={ch.id}
                                  type="button"
                                  onClick={() => setSelectedMtChannel(ch.id)}
                                  className={`rounded-lg border px-3.5 py-2 text-xs font-bold ${
                                    selectedMtChannel === ch.id
                                      ? 'border-navy-800 bg-navy-800 text-white'
                                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {ch.label}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              disabled={savingStep || openingSnap}
                              onClick={() => handlePayWithMidtrans(false)}
                              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-navy-800 px-5 py-2.5 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                            >
                              <CreditCard className="h-4 w-4" />
                              {savingStep ? 'Menyiapkan pembayaran...' : 'Bayar Sekarang'}
                            </button>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                          <p className="font-bold">Midtrans Sandbox Belum Dikonfigurasi</p>
                          <p className="mt-1 leading-relaxed">
                            Tambahkan <span className="font-mono font-semibold">MIDTRANS_SERVER_KEY</span> dan{' '}
                            <span className="font-mono font-semibold">MIDTRANS_CLIENT_KEY</span> (Sandbox) pada menu{' '}
                            <strong>Settings → Secrets</strong> untuk mengaktifkan jendela pembayaran Midtrans Snap.
                            {paymentDetail?.allowSimulation
                              ? ' Sementara itu, Anda masih dapat menguji pembayaran menggunakan Virtual Account lokal di bawah.'
                              : ''}
                          </p>
                        </div>

                        {(!paymentDetail?.payment ||
                          paymentDetail.payment.status === 'expired' ||
                          paymentDetail.payment.status === 'failed') && (
                          <div className="mt-6 border-t border-slate-200 pt-5">
                            <label className="block text-xs font-bold text-slate-700">Pilih Bank Virtual Account</label>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {(['BRI', 'BNI', 'MANDIRI', 'BCA'] as const).map((bank) => (
                                <button
                                  key={bank}
                                  type="button"
                                  onClick={() => setSelectedBank(bank)}
                                  className={`rounded-lg border px-4 py-2 text-xs font-bold ${
                                    selectedBank === bank
                                      ? 'border-navy-800 bg-navy-800 text-white'
                                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  VA {bank}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              disabled={savingStep}
                              onClick={handleCreateVa}
                              className="mt-4 rounded-lg bg-navy-800 px-5 py-2.5 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                            >
                              {savingStep ? 'Membuat VA...' : 'Terbitkan Nomor Virtual Account'}
                            </button>
                          </div>
                        )}
                      </>
                    )}

                    {paymentDetail?.payment && (
                      <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div>
                            <p className="text-xs text-slate-500">Nomor Invoice / Order ID</p>
                            <p className="mt-1 font-mono text-sm font-bold text-slate-900">
                              {paymentDetail.payment.invoice_number}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Kanal Pembayaran</p>
                            <p className="mt-1 text-sm font-bold text-slate-900">
                              {paymentDetail.payment.payment_gateway === 'midtrans_sandbox'
                                ? `Midtrans · ${paymentDetail.payment.bank_code}${
                                    paymentDetail.payment.payment_method
                                      ? ` (${paymentDetail.payment.payment_method})`
                                      : ''
                                  }`
                                : `VA ${paymentDetail.payment.bank_code}`}
                            </p>
                          </div>

                          {!paymentDetail.payment.va_number.startsWith('MT-SNAP-') && (
                            <div className="sm:col-span-2">
                              <p className="text-xs text-slate-500">Nomor Virtual Account / Kode Bayar</p>
                              <div className="mt-1 flex flex-wrap items-center gap-3">
                                <span className="font-mono text-xl font-bold tracking-wider text-navy-900">
                                  {paymentDetail.payment.va_number}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(paymentDetail.payment!.va_number);
                                    setCopiedVa(true);
                                    setTimeout(() => setCopiedVa(false), 1800);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                                >
                                  <Copy className="h-3 w-3" />
                                  {copiedVa ? 'Tersalin' : 'Salin Kode'}
                                </button>
                              </div>
                            </div>
                          )}

                          <div>
                            <p className="text-xs text-slate-500">Batas Waktu Pembayaran</p>
                            <p className="mt-1 tabular-nums text-xs font-semibold text-slate-800">
                              {formatDateTime(paymentDetail.payment.expired_at)}
                            </p>
                          </div>
                          {paymentDetail.payment.paid_at && (
                            <div>
                              <p className="text-xs text-slate-500">Waktu Lunas</p>
                              <p className="mt-1 tabular-nums text-xs font-semibold text-emerald-700">
                                {formatDateTime(paymentDetail.payment.paid_at)}
                              </p>
                            </div>
                          )}
                        </div>

                        {paymentDetail.payment.status === 'pending' &&
                          paymentDetail.payment.payment_gateway === 'midtrans_sandbox' &&
                          paymentDetail.midtrans?.configured && (
                            <div className="mt-5 space-y-3 border-t border-slate-200 pt-4">
                              <div className="flex flex-wrap items-center gap-2.5">
                                {paymentDetail.payment.snap_token && (
                                  <button
                                    type="button"
                                    disabled={savingStep || openingSnap}
                                    onClick={() =>
                                      openSnapPopup(
                                        paymentDetail.payment!.snap_token!,
                                        paymentDetail.payment!.id,
                                        paymentDetail.midtrans!
                                      )
                                    }
                                    className="inline-flex items-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                                  >
                                    <CreditCard className="h-3.5 w-3.5" />
                                    {openingSnap ? 'Membuka Pop-up...' : 'Lanjutkan Pembayaran'}
                                  </button>
                                )}

                                {paymentDetail.payment.snap_redirect_url && (
                                  <a
                                    href={paymentDetail.payment.snap_redirect_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-navy-200 bg-navy-50 px-3.5 py-2 text-xs font-bold text-navy-800 hover:bg-navy-100"
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    Buka Halaman Pembayaran
                                  </a>
                                )}

                                <button
                                  type="button"
                                  disabled={syncingPayment}
                                  onClick={() => handleSyncMidtrans(paymentDetail.payment!.id)}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                                >
                                  <RefreshCw className={`h-3.5 w-3.5 ${syncingPayment ? 'animate-spin' : ''}`} />
                                  {syncingPayment ? 'Memeriksa...' : 'Cek Status'}
                                </button>

                                <button
                                  type="button"
                                  disabled={savingStep || openingSnap}
                                  onClick={() => handlePayWithMidtrans(true)}
                                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                                >
                                  Buat Tagihan Baru
                                </button>
                              </div>

                              <p className="text-[11px] leading-relaxed text-slate-500">
                                Jika pop-up Midtrans tidak muncul atau terblokir oleh browser, gunakan tombol{' '}
                                <strong>Buka Halaman Pembayaran</strong> untuk membuka halaman Midtrans di tab baru. Setelah selesai di{' '}
                                <span className="font-mono font-semibold text-slate-700">simulator.sandbox.midtrans.com</span>, klik{' '}
                                <strong>Cek Status</strong>.
                              </p>
                            </div>
                          )}

                        {paymentDetail.payment.status === 'pending' &&
                          paymentDetail.payment.payment_gateway !== 'midtrans_sandbox' &&
                          paymentDetail.midtrans?.configured && (
                            <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-slate-200 pt-4">
                              <button
                                type="button"
                                disabled={savingStep || openingSnap}
                                onClick={() => handlePayWithMidtrans(true)}
                                className="inline-flex items-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-bold text-white hover:bg-navy-900 disabled:opacity-50"
                              >
                                <CreditCard className="h-3.5 w-3.5" />
                                Bayar Sekarang
                              </button>
                            </div>
                          )}

                        {paymentDetail.payment.status === 'pending' && paymentDetail.allowSimulation && (
                          <div className="mt-4 border-t border-slate-200 pt-4">
                            <button
                              type="button"
                              disabled={savingStep}
                              onClick={handleSimulatePayment}
                              className="rounded-lg bg-gold-500 px-4 py-2 text-xs font-bold text-navy-900 hover:bg-gold-400 disabled:opacity-50"
                            >
                              {savingStep ? 'Memproses...' : 'Simulasi Lunas'}
                            </button>
                          </div>
                        )}

                        {paymentDetail.payment.status === 'paid' && (
                          <div className="mt-5 border-t border-slate-200 pt-4">
                            <button
                              type="button"
                              onClick={() => onSelectRoute('receipt')}
                              className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                            >
                              Buka & Unduh Bukti Pendaftaran (PNG/JPG)
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {paymentDetail?.logs && paymentDetail.logs.length > 0 && (
                    <div className="rounded-xl border border-slate-200 bg-white p-6">
                      <h3 className="text-sm font-bold text-slate-900">Riwayat Aktivitas Pembayaran</h3>
                      <div className="mt-3 divide-y divide-slate-200 text-xs">
                        {paymentDetail.logs.map((log) => (
                          <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <span className="font-mono font-semibold text-slate-800">{log.event_type}</span>
                            <StatusBadge status={log.status} />
                            <span className="tabular-nums text-slate-500">{formatDateTime(log.created_at)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ==================== RECEIPT PNG / JPG ==================== */}
          {route === 'receipt' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              {receiptError ? (
                <div className="py-8 text-center">
                  <Lock className="mx-auto h-8 w-8 text-slate-400" />
                  <h2 className="mt-3 text-base font-bold text-slate-900">Bukti Pendaftaran Belum Tersedia</h2>
                  <p className="mt-1 text-sm text-slate-600">{receiptError}</p>
                </div>
              ) : receiptData ? (
                <ReceiptCanvas
                  data={{
                    receiptNumber: receiptData.receipt.receipt_number,
                    verificationToken: receiptData.receipt.verification_token,
                    issuedAt: receiptData.receipt.issued_at,
                    registrationCode: receiptData.registration.registration_code || '-',
                    studentName: receiptData.studentData?.full_name || user.name,
                    nisn: receiptData.studentData?.nisn || '-',
                    birthPlace: receiptData.studentData?.birth_place || '-',
                    birthDate: receiptData.studentData?.birth_date || '-',
                    previousSchool: receiptData.studentData?.previous_school || '-',
                    majorName: receiptData.registration.major_name || '-',
                    periodName: receiptData.activePeriod.name,
                    academicYear: receiptData.activePeriod.academic_year,
                    invoiceNumber: receiptData.payment.invoice_number,
                    bankCode: receiptData.payment.bank_code,
                    amount: receiptData.payment.amount,
                    paidAt: receiptData.payment.paid_at || receiptData.receipt.issued_at,
                    pasFotoDocId: receiptData.pasFoto?.id ?? null,
                  }}
                />
              ) : (
                <p className="text-sm text-slate-500">Menyiapkan kartu bukti pendaftaran...</p>
              )}
            </div>
          )}

          {/* ==================== OFFLINE EXAM INFO ==================== */}
          {route === 'exam' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              {!examData?.hasReceipt ? (
                <div className="py-8 text-center">
                  <Lock className="mx-auto h-8 w-8 text-slate-400" />
                  <h2 className="mt-3 text-base font-bold text-slate-900">Informasi Jadwal Tes Offline</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Jadwal tes offline hanya diberikan kepada peserta yang sudah memiliki Bukti Pendaftaran lunas.
                  </p>
                </div>
              ) : !examData.exam ? (
                <div className="py-8 text-center">
                  <CalendarCheck className="mx-auto h-8 w-8 text-navy-700" />
                  <h2 className="mt-3 text-base font-bold text-slate-900">Menunggu Penempatan Sesi Tes</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Bukti Pendaftaran Anda sudah aktif. Panitia sedang menjadwalkan ruang dan sesi tes offline Anda.
                  </p>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                    <div>
                      <p className="text-xs font-bold text-navy-700 uppercase">Jadwal Tes Seleksi Offline</p>
                      <h2 className="mt-1 text-xl font-bold text-slate-900">{examData.exam.title}</h2>
                    </div>
                    <StatusBadge status={examData.exam.status} />
                  </div>

                  <dl className="grid gap-4 text-sm sm:grid-cols-2">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <dt className="text-xs text-slate-500">Tanggal & Waktu</dt>
                      <dd className="mt-1 tabular-nums font-bold text-slate-900">
                        {formatDateOnly(examData.exam.exam_date)} · {examData.exam.start_time} – {examData.exam.end_time} WIB
                      </dd>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <dt className="text-xs text-slate-500">Lokasi / Ruang Ujian</dt>
                      <dd className="mt-1 font-bold text-slate-900">{examData.exam.location}</dd>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <dt className="text-xs text-slate-500">Nomor Kursi Peserta</dt>
                      <dd className="mt-1 font-mono text-lg font-bold text-navy-900">
                        {examData.exam.seat_number || '-'}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <dt className="text-xs text-slate-500">Perlengkapan Wajib Dibawa</dt>
                      <dd className="mt-1 text-xs font-medium text-slate-700">
                        Kartu Bukti Pendaftaran (PNG/JPG dicetak), kartu identitas/pelajar, dan alat tulis.
                      </dd>
                    </div>
                  </dl>
                  {examData.exam.schedule_notes && (
                    <p className="text-xs text-slate-600">Catatan Panitia: {examData.exam.schedule_notes}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ==================== GRADUATION / SELECTION RESULT ==================== */}
          {route === 'selection' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              {!selectionData ? (
                <p className="text-sm text-slate-500">Memuat informasi hasil seleksi...</p>
              ) : !selectionData.visible ? (
                <div className="py-10 text-center">
                  <AlertTriangle className="mx-auto h-9 w-9 text-amber-600" />
                  <h2 className="mt-3 text-lg font-bold text-slate-900">Hasil Seleksi Belum Diumumkan</h2>
                  <p className="mx-auto mt-2 max-w-lg text-sm text-slate-600">
                    Panitia PPDB SMKS Global Prima Islamic School belum membuka pengumuman kelulusan atau waktu publikasi belum tercapai.
                  </p>
                  {selectionData.announcement?.announce_at && (
                    <p className="mt-4 inline-block rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-800 tabular-nums">
                      Jadwal Pengumuman: {formatDateTime(selectionData.announcement.announce_at)}
                    </p>
                  )}
                </div>
              ) : !selectionData.result ? (
                <div className="py-10 text-center">
                  <Award className="mx-auto h-9 w-9 text-slate-400" />
                  <h2 className="mt-3 text-lg font-bold text-slate-900">Data Hasil Seleksi Belum Tersedia</h2>
                  <p className="mx-auto mt-2 max-w-lg text-sm text-slate-600">
                    Nomor pendaftaran Anda belum tercatat pada daftar hasil seleksi periode{' '}
                    {selectionData.activePeriod?.name}. Hubungi panitia PPDB apabila terdapat kendala.
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div
                    className={`rounded-xl border p-6 ${
                      selectionData.result.result_status === 'passed'
                        ? 'border-emerald-200 bg-emerald-50'
                        : selectionData.result.result_status === 'failed'
                        ? 'border-rose-200 bg-rose-50'
                        : 'border-amber-200 bg-amber-50'
                    }`}
                  >
                    <p className="text-xs font-bold tracking-wider text-slate-600 uppercase">
                      Pengumuman Resmi Hasil Seleksi PPDB · {selectionData.activePeriod?.name}
                    </p>
                    <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                      {selectionData.result.result_status === 'passed'
                        ? 'SELAMAT, ANDA DINYATAKAN LULUS'
                        : selectionData.result.result_status === 'failed'
                        ? 'MOHON MAAF, ANDA DINYATAKAN TIDAK LULUS'
                        : 'HASIL SELEKSI MASIH DALAM STATUS PENDING'}
                    </h2>
                    <div className="mt-3">
                      <StatusBadge status={selectionData.result.result_status} />
                    </div>
                  </div>

                  <dl className="grid gap-4 text-sm sm:grid-cols-3">
                    <div className="rounded-lg border border-slate-200 p-4">
                      <dt className="text-xs text-slate-500">Nomor Pendaftaran</dt>
                      <dd className="mt-1 font-mono font-bold text-slate-900">
                        {selectionData.registration?.registration_code || '—'}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-4">
                      <dt className="text-xs text-slate-500">Nama Calon Siswa</dt>
                      <dd className="mt-1 font-bold text-slate-900">{selectionData.registration?.student_name}</dd>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-4">
                      <dt className="text-xs text-slate-500">Jurusan Dipilih</dt>
                      <dd className="mt-1 font-bold text-slate-900">
                        {selectionData.registration?.major_name || '—'}
                      </dd>
                    </div>
                  </dl>

                  {selectionData.result.announcement_note && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
                      <p className="text-xs font-bold text-slate-700 uppercase">Catatan dari Sekolah</p>
                      <p className="mt-1.5 text-slate-800">{selectionData.result.announcement_note}</p>
                    </div>
                  )}

                  {selectionData.result.result_status === 'passed' && (
                    <div className="rounded-lg border border-navy-200 bg-navy-50 p-5 text-sm text-navy-900">
                      <h3 className="font-bold">Langkah Selanjutnya bagi Peserta Lulus</h3>
                      <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed">
                        <li>Simpan Kartu Bukti Pendaftaran dan tangkapan layar pengumuman kelulusan ini.</li>
                        <li>Lakukan daftar ulang sesuai jadwal yang diinformasikan oleh panitia PPDB SMKS Global Prima Islamic School.</li>
                        <li>Bawa dokumen asli (KK, Akta Kelahiran, Ijazah/SKL) saat verifikasi daftar ulang di sekolah.</li>
                      </ol>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ==================== NOTIFICATIONS ==================== */}
          {route === 'notifications' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <h2 className="text-lg sm:text-[20px] font-semibold text-slate-800">Kotak Notifikasi Pendaftar</h2>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/api/applicant/notifications/read-all', { method: 'POST' });
                    const res = await apiFetch<{ notifications: AppNotification[] }>('/api/applicant/notifications');
                    setNotifications(res.notifications);
                    await loadDashboard();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Tandai Semua Dibaca
                </button>
              </div>

              {notifications.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500">Belum ada notifikasi.</p>
              ) : (
                <div className="mt-4 divide-y divide-slate-200">
                  {notifications.map((n) => (
                    <div
                      key={n.id}
                      className={`flex flex-wrap items-start justify-between gap-3 py-4 ${
                        n.read_at ? 'opacity-75' : ''
                      }`}
                    >
                      <div className="max-w-2xl">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-bold text-slate-900">{n.title}</p>
                          {!n.read_at && <span className="text-xs font-bold text-navy-700">· Baru</span>}
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600">{n.message}</p>
                        <p className="mt-1.5 tabular-nums text-xs text-slate-400">{formatDateTime(n.created_at)}</p>
                      </div>
                      {!n.read_at && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/applicant/notifications/${n.id}/read`, { method: 'POST' });
                            const res = await apiFetch<{ notifications: AppNotification[] }>(
                              '/api/applicant/notifications'
                            );
                            setNotifications(res.notifications);
                            await loadDashboard();
                          }}
                          className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Tandai Dibaca
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {previewDoc && (
        <PrivateDocViewer
          docId={previewDoc.id}
          title={previewDoc.title}
          mimeType={previewDoc.mimeType}
          onClose={() => setPreviewDoc(null)}
        />
      )}
    </DashboardLayout>
  );
};
