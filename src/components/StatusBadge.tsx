import React from 'react';
import { Check, Clock, AlertTriangle, X, FileText, Minus } from 'lucide-react';

interface StatusBadgeProps {
  status: string | null | undefined;
  className?: string;
}

const STATUS_CONFIG: Record<
  string,
  { label: string; colorClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  // Registration statuses
  draft: { label: 'Draft', colorClass: 'text-slate-600', Icon: FileText },
  submitted: { label: 'Dikirim (Menunggu Review)', colorClass: 'text-sky-700', Icon: Clock },
  under_review: { label: 'Sedang Ditinjau', colorClass: 'text-indigo-700', Icon: Clock },
  revision: { label: 'Perlu Revisi', colorClass: 'text-amber-700', Icon: AlertTriangle },
  approved: { label: 'Disetujui (Approved)', colorClass: 'text-emerald-700', Icon: Check },
  rejected: { label: 'Ditolak', colorClass: 'text-rose-700', Icon: X },

  // Document & verification statuses
  pending_verification: { label: 'Menunggu Verifikasi', colorClass: 'text-amber-700', Icon: Clock },
  valid: { label: 'Valid', colorClass: 'text-emerald-700', Icon: Check },
  invalid: { label: 'Tidak Valid', colorClass: 'text-rose-700', Icon: X },

  // Payment statuses
  pending: { label: 'Menunggu Pembayaran', colorClass: 'text-amber-700', Icon: Clock },
  paid: { label: 'Lunas (Paid)', colorClass: 'text-emerald-700', Icon: Check },
  expired: { label: 'Kedaluwarsa', colorClass: 'text-slate-600', Icon: Minus },
  failed: { label: 'Gagal', colorClass: 'text-rose-700', Icon: X },
  unpaid: { label: 'Belum Dibayar', colorClass: 'text-slate-500', Icon: Minus },

  // Exam statuses
  not_scheduled: { label: 'Belum Dijadwalkan', colorClass: 'text-slate-500', Icon: Minus },
  scheduled: { label: 'Terjadwal', colorClass: 'text-sky-700', Icon: Clock },
  completed: { label: 'Hadir / Selesai', colorClass: 'text-emerald-700', Icon: Check },
  absent: { label: 'Tidak Hadir', colorClass: 'text-rose-700', Icon: X },

  // Selection / Announcement statuses
  passed: { label: 'LULUS', colorClass: 'text-emerald-700', Icon: Check },
  selection_failed: { label: 'TIDAK LULUS', colorClass: 'text-rose-700', Icon: X },
  selection_pending: { label: 'Menunggu Hasil/Belum Diumumkan', colorClass: 'text-amber-700', Icon: Clock },
  published: { label: 'Dipublikasikan', colorClass: 'text-emerald-700', Icon: Check },
  unpublished: { label: 'Ditarik / Nonaktif', colorClass: 'text-rose-700', Icon: X },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, className = '' }) => {
  const key = (status || 'draft').toLowerCase();
  const cfg = STATUS_CONFIG[key] || {
    label: status || '—',
    colorClass: 'text-slate-700',
    Icon: Minus,
  };
  const Icon = cfg.Icon;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold tracking-tight ${cfg.colorClass} ${className}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span>{cfg.label}</span>
    </span>
  );
};
