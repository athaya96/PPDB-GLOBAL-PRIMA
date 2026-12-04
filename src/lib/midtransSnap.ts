export interface MidtransSnapCallbacks {
  onSuccess?: (result: Record<string, unknown>) => void;
  onPending?: (result: Record<string, unknown>) => void;
  onError?: (result: Record<string, unknown>) => void;
  onClose?: () => void;
}

declare global {
  interface Window {
    snap?: {
      pay: (snapToken: string, callbacks?: MidtransSnapCallbacks) => void;
    };
  }
}

let loadPromise: Promise<void> | null = null;
let loadedKey: string | null = null;

export function loadMidtransSnap(snapJsUrl: string, clientKey: string): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Browser environment tidak tersedia.'));
  }

  const cacheKey = `${snapJsUrl}::${clientKey}`;
  if (window.snap && loadedKey === cacheKey) {
    return Promise.resolve();
  }

  if (loadPromise && loadedKey === cacheKey) {
    return loadPromise;
  }

  loadedKey = cacheKey;
  loadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-midtrans-snap="true"]');
    if (existing) {
      if (existing.src === snapJsUrl && existing.getAttribute('data-client-key') === clientKey && window.snap) {
        resolve();
        return;
      }
      existing.remove();
    }

    const script = document.createElement('script');
    script.src = snapJsUrl;
    script.async = true;
    script.setAttribute('data-client-key', clientKey);
    script.setAttribute('data-midtrans-snap', 'true');
    script.onload = () => {
      if (window.snap) {
        resolve();
      } else {
        loadPromise = null;
        reject(new Error('Midtrans Snap gagal diinisialisasi.'));
      }
    };
    script.onerror = () => {
      loadPromise = null;
      reject(new Error('Gagal memuat skrip Midtrans Snap.js. Periksa koneksi atau Client Key Sandbox.'));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}
