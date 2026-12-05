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
      hide?: () => void;
    };
  }
}

let loadPromise: Promise<void> | null = null;
let loadedKey: string | null = null;
let activeSnapPromise: Promise<void> | null = null;

export function cleanupSnapDom(): void {
  if (typeof document === 'undefined') return;
  const selectors = [
    '#snap-midtrans',
    'iframe[src*="app.sandbox.midtrans.com/snap"]',
    'iframe[src*="app.midtrans.com/snap"]',
  ];
  document.querySelectorAll(selectors.join(',')).forEach((el) => el.remove());
}

export function hideMidtransSnap(): void {
  if (typeof window === 'undefined') return;
  try {
    window.snap?.hide?.();
  } catch {
    // Ignore invalid state transition errors when Snap is already closed
  }
}

export function resetMidtransSnap(): void {
  hideMidtransSnap();
  cleanupSnapDom();
  if (typeof document !== 'undefined') {
    document.querySelectorAll('script[data-midtrans-snap="true"]').forEach((el) => el.remove());
  }
  loadPromise = null;
  loadedKey = null;
  if (typeof window !== 'undefined') {
    try {
      delete window.snap;
    } catch {
      window.snap = undefined;
    }
  }
}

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

function isSnapInViewError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /PopupInView|Invalid state transition|not allowed to be called in this state/i.test(msg);
}

export async function payWithMidtransSnap(
  snapJsUrl: string,
  clientKey: string,
  snapToken: string,
  callbacks?: MidtransSnapCallbacks
): Promise<void> {
  if (activeSnapPromise) {
    return activeSnapPromise;
  }

  const run = async () => {
    await loadMidtransSnap(snapJsUrl, clientKey);

    if (!window.snap) {
      throw new Error('Popup Midtrans Snap belum siap.');
    }

    // If a stale Snap iframe/overlay is still present in DOM, clear it first
    if (typeof document !== 'undefined' && document.querySelector('#snap-midtrans')) {
      hideMidtransSnap();
      await new Promise((r) => setTimeout(r, 60));
      if (document.querySelector('#snap-midtrans')) {
        resetMidtransSnap();
        await loadMidtransSnap(snapJsUrl, clientKey);
      }
    }

    if (!window.snap) {
      throw new Error('Popup Midtrans Snap belum siap.');
    }

    try {
      window.snap.pay(snapToken, callbacks);
    } catch (err) {
      if (!isSnapInViewError(err)) {
        throw err;
      }
      // Recover cleanly from stuck PopupInView state by reloading Snap.js once
      resetMidtransSnap();
      await loadMidtransSnap(snapJsUrl, clientKey);
      if (!window.snap) {
        throw new Error('Popup Midtrans Snap gagal dimuat ulang.');
      }
      window.snap.pay(snapToken, callbacks);
    }
  };

  activeSnapPromise = run().finally(() => {
    activeSnapPromise = null;
  });

  return activeSnapPromise;
}
