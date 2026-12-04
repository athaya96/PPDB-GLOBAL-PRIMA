import React, { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { apiFetchBlobUrl, formatDateOnly, formatDateTime, formatRupiah } from '../lib/api';

export interface ReceiptCardData {
  receiptNumber: string;
  verificationToken: string;
  issuedAt: string;
  registrationCode: string;
  studentName: string;
  nisn: string;
  birthPlace: string;
  birthDate: string;
  previousSchool: string;
  majorName: string;
  periodName: string;
  academicYear: string;
  invoiceNumber: string;
  bankCode: string;
  amount: number;
  paidAt: string;
  pasFotoDocId?: number | null;
}

interface ReceiptCanvasProps {
  data: ReceiptCardData;
}

function drawVerificationMatrix(
  ctx: CanvasRenderingContext2D,
  token: string,
  x: number,
  y: number,
  size: number
): void {
  const cells = 11;
  const cellSize = size / cells;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x - 6, y - 6, size + 12, size + 12);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.strokeRect(x - 6, y - 6, size + 12, size + 12);

  let seed = 0;
  for (let i = 0; i < token.length; i++) {
    seed = (seed * 31 + token.charCodeAt(i)) >>> 0;
  }

  ctx.fillStyle = '#091b35';
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const isCornerMarker =
        (r < 3 && c < 3) || (r < 3 && c >= cells - 3) || (r >= cells - 3 && c < 3);
      if (isCornerMarker) {
        ctx.fillRect(x + c * cellSize, y + r * cellSize, cellSize - 0.5, cellSize - 0.5);
        continue;
      }
      seed = (seed * 1664525 + 1013904223) >>> 0;
      if ((seed & 3) === 0 || (seed & 7) === 1) {
        ctx.fillRect(x + c * cellSize, y + r * cellSize, cellSize - 0.5, cellSize - 0.5);
      }
    }
  }
}

export const ReceiptCanvas: React.FC<ReceiptCanvasProps> = ({ data }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [photoImg, setPhotoImg] = useState<HTMLImageElement | null>(null);
  const [logoImg, setLogoImg] = useState<HTMLImageElement | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const img = new Image();
    img.onload = () => {
      if (active) setLogoImg(img);
    };
    img.src = '/assets/aistudio/905321252_1490085959884777_3565320877332388429_n_1933f40f.jpg';
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    if (!data.pasFotoDocId) {
      setPhotoImg(null);
      return;
    }

    apiFetchBlobUrl(`/api/documents/${data.pasFotoDocId}`)
      .then((res) => {
        if (!active) {
          URL.revokeObjectURL(res.blobUrl);
          return;
        }
        objectUrl = res.blobUrl;
        const img = new Image();
        img.onload = () => {
          if (active) setPhotoImg(img);
        };
        img.onerror = () => {
          if (active) setPhotoImg(null);
        };
        img.src = res.blobUrl;
      })
      .catch(() => {
        if (active) setPhotoImg(null);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [data.pasFotoDocId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = 1000;
    const H = 620;
    canvas.width = W;
    canvas.height = H;

    // White base card
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Subtle geometric border
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, W - 24, H - 24);

    // Navy Header Band
    ctx.fillStyle = '#091b35';
    ctx.fillRect(12, 12, W - 24, 118);

    // Gold Accent Stripe
    ctx.fillStyle = '#eab308';
    ctx.fillRect(12, 130, W - 24, 6);

    // School Logo Crest
    if (logoImg) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(68, 71, 31, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.clip();
      ctx.drawImage(logoImg, 37, 40, 62, 62);
      ctx.restore();
    } else {
      ctx.fillStyle = '#eab308';
      ctx.beginPath();
      ctx.arc(68, 71, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#091b35';
      ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('GP', 68, 77);
    }

    // Header Titles
    ctx.textAlign = 'left';
    ctx.fillStyle = '#facc15';
    ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('PANITIA PENERIMAAN PESERTA DIDIK BARU (PPDB)', 114, 52);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 21px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('SMKS GLOBAL PRIMA ISLAMIC SCHOOL', 114, 84);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 13px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(`Kartu Bukti Pendaftaran Resmi · ${data.periodName} (${data.academicYear})`, 114, 108);

    // Receipt Number on Top Right
    ctx.textAlign = 'right';
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('NOMOR BUKTI PENDAFTARAN', W - 44, 52);

    ctx.fillStyle = '#facc15';
    ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(data.receiptNumber, W - 44, 80);

    ctx.fillStyle = '#86efac';
    ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('STATUS: TERVERIFIKASI & LUNAS', W - 44, 106);

    // Left Column: Student Photo Box
    ctx.textAlign = 'left';
    const photoX = 48;
    const photoY = 172;
    const photoW = 165;
    const photoH = 220;

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(photoX, photoY, photoW, photoH);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(photoX, photoY, photoW, photoH);

    if (photoImg) {
      const ratio = Math.max(photoW / photoImg.width, photoH / photoImg.height);
      const drawW = photoImg.width * ratio;
      const drawH = photoImg.height * ratio;
      const offsetX = photoX + (photoW - drawW) / 2;
      const offsetY = photoY + (photoH - drawH) / 2;
      ctx.save();
      ctx.beginPath();
      ctx.rect(photoX, photoY, photoW, photoH);
      ctx.clip();
      ctx.drawImage(photoImg, offsetX, offsetY, drawW, drawH);
      ctx.restore();
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PAS FOTO', photoX + photoW / 2, photoY + photoH / 2 - 4);
      ctx.font = '500 11px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('3 x 4', photoX + photoW / 2, photoY + photoH / 2 + 16);
      ctx.textAlign = 'left';
    }

    // Center Details Table
    const infoX = 248;
    let curY = 186;
    const rowGap = 42;

    const rows: Array<[string, string, boolean?]> = [
      ['KODE PENDAFTARAN', data.registrationCode || '-', true],
      ['NAMA CALON SISWA', data.studentName || '-', false],
      ['NISN', data.nisn || '-', true],
      ['TEMPAT, TANGGAL LAHIR', `${data.birthPlace || '-'}, ${formatDateOnly(data.birthDate)}`, false],
      ['ASAL SEKOLAH', data.previousSchool || '-', false],
      ['KOMPETENSI KEAHLIAN', data.majorName || '-', false],
    ];

    for (const [label, value] of rows) {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(label, infoX, curY);

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 16px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(value.slice(0, 48), infoX, curY + 20);
      curY += rowGap;
    }

    // Right Column: Payment Summary + Verification Matrix
    const rightX = 720;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(rightX, 172, 236, 134);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.strokeRect(rightX, 172, 236, 134);

    ctx.fillStyle = '#091b35';
    ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('RINGKASAN PEMBAYARAN', rightX + 16, 196);

    ctx.fillStyle = '#475569';
    ctx.font = '500 12px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(`Invoice: ${data.invoiceNumber}`, rightX + 16, 222);
    const vaBanks = ['BRI', 'BNI', 'MANDIRI', 'BCA', 'PERMATA', 'CIMB'];
    const channelText = vaBanks.includes(data.bankCode.toUpperCase())
      ? `VA ${data.bankCode}`
      : `Midtrans (${data.bankCode})`;
    ctx.fillText(`Kanal: ${channelText}`, rightX + 16, 242);
    ctx.fillText(`Lunas: ${formatDateTime(data.paidAt)}`, rightX + 16, 262);

    ctx.fillStyle = '#0f294e';
    ctx.font = '700 16px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(formatRupiah(data.amount), rightX + 16, 290);

    // Verification Matrix
    drawVerificationMatrix(ctx, data.verificationToken, rightX + 58, 326, 120);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#475569';
    ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(`TOKEN: ${data.verificationToken.slice(0, 16).toUpperCase()}`, rightX + 118, 466);

    // Footer Instruction Strip
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(12, H - 92, W - 24, 80);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('KETENTUAN PESERTA:', 48, H - 62);
    ctx.fillStyle = '#475569';
    ctx.font = '500 12px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(
      '1. Simpan dan cetak kartu bukti ini sebagai syarat mengikuti Tes Seleksi Offline di SMKS Global Prima Islamic School.',
      48,
      H - 42
    );
    ctx.fillText(
      `2. Diterbitkan secara otomatis pada ${formatDateTime(data.issuedAt)} · Dokumen sah tanpa tanda tangan basah.`,
      48,
      H - 24
    );

    setReady(true);
  }, [data, photoImg, logoImg]);

  const handleDownload = (format: 'png' | 'jpeg') => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const ext = format === 'png' ? 'png' : 'jpg';
    const dataUrl = canvas.toDataURL(mime, 0.95);
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `bukti-pendaftaran-${data.registrationCode || data.receiptNumber}.${ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-900">Pratinjau Kartu Bukti Pendaftaran (1000 × 620 px)</p>
          <p className="text-xs text-slate-500">
            Nomor Bukti: <span className="font-mono font-semibold text-slate-700">{data.receiptNumber}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!ready}
            onClick={() => handleDownload('png')}
            className="inline-flex items-center gap-2 rounded-lg bg-navy-800 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-900 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Unduh PNG
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={() => handleDownload('jpeg')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Unduh JPG
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-100 p-3">
        <canvas
          ref={canvasRef}
          className="mx-auto block w-full max-w-[920px] rounded-lg bg-white shadow-sm"
        />
      </div>
    </div>
  );
};
