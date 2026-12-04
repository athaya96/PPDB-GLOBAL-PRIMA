import React, { useEffect, useState } from 'react';
import { Download, FileText, X } from 'lucide-react';
import { apiDownload, apiFetchBlobUrl } from '../lib/api';

interface PrivateDocViewerProps {
  docId: number;
  title: string;
  mimeType: string;
  onClose: () => void;
}

export const PrivateDocViewer: React.FC<PrivateDocViewerProps> = ({
  docId,
  title,
  mimeType,
  onClose,
}) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    apiFetchBlobUrl(`/api/documents/${docId}`)
      .then((res) => {
        if (!active) {
          URL.revokeObjectURL(res.blobUrl);
          return;
        }
        createdUrl = res.blobUrl;
        setBlobUrl(res.blobUrl);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Gagal memuat dokumen.');
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [docId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <FileText className="h-4 w-4 text-navy-800" />
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => apiDownload(`/api/documents/${docId}`, title)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Unduh
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              aria-label="Tutup pratinjau"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-100 p-4">
          {error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div>
          ) : !blobUrl ? (
            <div className="flex h-64 items-center justify-center text-sm text-slate-500">Memuat berkas privat...</div>
          ) : mimeType.startsWith('image/') ? (
            <img src={blobUrl} alt={title} className="mx-auto max-h-[70vh] rounded-lg border border-slate-200 bg-white object-contain" />
          ) : (
            <iframe src={blobUrl} title={title} className="h-[70vh] w-full rounded-lg border border-slate-200 bg-white" />
          )}
        </div>
      </div>
    </div>
  );
};
