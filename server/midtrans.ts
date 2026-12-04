import crypto from 'crypto';

export interface MidtransConfig {
  configured: boolean;
  isProduction: boolean;
  serverKey: string;
  clientKey: string;
  snapApiUrl: string;
  coreApiBaseUrl: string;
  snapJsUrl: string;
}

export function getMidtransConfig(): MidtransConfig {
  const serverKey = process.env.MIDTRANS_SERVER_KEY?.trim() || '';
  const clientKey = process.env.MIDTRANS_CLIENT_KEY?.trim() || '';
  const isProduction = process.env.MIDTRANS_IS_PRODUCTION?.trim().toLowerCase() === 'true';

  return {
    configured: Boolean(serverKey && clientKey),
    isProduction,
    serverKey,
    clientKey,
    snapApiUrl: isProduction
      ? 'https://app.midtrans.com/snap/v1/transactions'
      : 'https://app.sandbox.midtrans.com/snap/v1/transactions',
    coreApiBaseUrl: isProduction
      ? 'https://api.midtrans.com/v2'
      : 'https://api.sandbox.midtrans.com/v2',
    snapJsUrl: isProduction
      ? 'https://app.midtrans.com/snap/snap.js'
      : 'https://app.sandbox.midtrans.com/snap/snap.js',
  };
}

function buildAuthHeader(serverKey: string): string {
  return `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`;
}

export type MidtransChannelPreference = 'ALL' | 'BCA' | 'BNI' | 'BRI' | 'MANDIRI' | 'PERMATA' | 'QRIS';

const CHANNEL_ENABLED_PAYMENTS: Record<MidtransChannelPreference, string[] | undefined> = {
  ALL: undefined,
  BCA: ['bca_va'],
  BNI: ['bni_va'],
  BRI: ['bri_va'],
  MANDIRI: ['echannel'],
  PERMATA: ['permata_va'],
  QRIS: ['other_qris', 'gopay', 'shopeepay'],
};

export interface CreateSnapParams {
  orderId: string;
  grossAmount: number;
  customerName: string;
  customerEmail: string;
  customerPhone?: string | null;
  itemName: string;
  channelPreference?: MidtransChannelPreference;
  callbackUrl?: string;
}

export interface CreateSnapResult {
  token: string;
  redirect_url: string;
}

function assertMidtransKeyFormat(cfg: MidtransConfig): void {
  if (!cfg.isProduction) {
    if (!cfg.serverKey.startsWith('SB-Mid-server-') || !cfg.clientKey.startsWith('SB-Mid-client-')) {
      throw new Error(
        'Format kunci Midtrans Sandbox tidak sesuai. Pastikan MIDTRANS_SERVER_KEY diawali "SB-Mid-server-" dan MIDTRANS_CLIENT_KEY diawali "SB-Mid-client-" (tanpa teks tambahan di depannya).'
      );
    }
  } else {
    if (!cfg.serverKey.startsWith('Mid-server-') || !cfg.clientKey.startsWith('Mid-client-')) {
      throw new Error(
        'Format kunci Midtrans Production tidak sesuai. Pastikan MIDTRANS_SERVER_KEY diawali "Mid-server-" dan MIDTRANS_CLIENT_KEY diawali "Mid-client-".'
      );
    }
  }
}

export async function createMidtransSnapTransaction(params: CreateSnapParams): Promise<CreateSnapResult> {
  const cfg = getMidtransConfig();
  if (!cfg.configured) {
    throw new Error('MIDTRANS_SERVER_KEY dan MIDTRANS_CLIENT_KEY belum dikonfigurasi di server.');
  }
  assertMidtransKeyFormat(cfg);

  const amountInt = Math.round(Number(params.grossAmount));
  if (!Number.isFinite(amountInt) || amountInt <= 0) {
    throw new Error('Nominal pembayaran harus lebih besar dari Rp 0 untuk diproses via Midtrans.');
  }

  const nameParts = params.customerName.trim().split(/\s+/);
  const firstName = nameParts[0] || 'Calon Siswa';
  const lastName = nameParts.slice(1).join(' ') || undefined;

  const payload: Record<string, unknown> = {
    transaction_details: {
      order_id: params.orderId,
      gross_amount: amountInt,
    },
    customer_details: {
      first_name: firstName.slice(0, 50),
      ...(lastName ? { last_name: lastName.slice(0, 50) } : {}),
      email: params.customerEmail,
      ...(params.customerPhone ? { phone: params.customerPhone.slice(0, 20) } : {}),
    },
    item_details: [
      {
        id: 'PPDB-REG-FEE',
        price: amountInt,
        quantity: 1,
        name: params.itemName.slice(0, 50),
      },
    ],
    expiry: {
      unit: 'hours',
      duration: 24,
    },
  };

  const enabled = params.channelPreference ? CHANNEL_ENABLED_PAYMENTS[params.channelPreference] : undefined;
  if (enabled && enabled.length > 0) {
    payload.enabled_payments = enabled;
  }

  if (params.callbackUrl) {
    payload.callbacks = {
      finish: params.callbackUrl,
    };
  }

  const response = await fetch(cfg.snapApiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: buildAuthHeader(cfg.serverKey),
    },
    body: JSON.stringify(payload),
  });

  const data = (await response.json().catch(() => null)) as
    | { token?: string; redirect_url?: string; error_messages?: string[] }
    | null;

  if (!response.ok || !data?.token) {
    const errDetail = data?.error_messages?.join('; ') || `Midtrans Snap merespons status ${response.status}`;
    throw new Error(`Gagal membuat transaksi Midtrans Snap: ${errDetail}`);
  }

  return {
    token: data.token,
    redirect_url: data.redirect_url || '',
  };
}

export interface MidtransTransactionStatusResponse {
  status_code?: string;
  status_message?: string;
  transaction_id?: string;
  order_id?: string;
  gross_amount?: string;
  payment_type?: string;
  transaction_status?: string;
  fraud_status?: string;
  settlement_time?: string;
  transaction_time?: string;
  expiry_time?: string;
  signature_key?: string;
  va_numbers?: Array<{ bank?: string; va_number?: string }>;
  permata_va_number?: string;
  bill_key?: string;
  biller_code?: string;
  payment_code?: string;
  store?: string;
}

export async function getMidtransTransactionStatus(orderId: string): Promise<MidtransTransactionStatusResponse> {
  const cfg = getMidtransConfig();
  if (!cfg.configured) {
    throw new Error('MIDTRANS_SERVER_KEY belum dikonfigurasi.');
  }
  assertMidtransKeyFormat(cfg);

  const url = `${cfg.coreApiBaseUrl}/${encodeURIComponent(orderId)}/status`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: buildAuthHeader(cfg.serverKey),
    },
  });

  const data = (await response.json().catch(() => null)) as MidtransTransactionStatusResponse | null;
  if (!response.ok || !data) {
    throw new Error(data?.status_message || `Gagal memeriksa status Midtrans (${response.status}).`);
  }

  return data;
}

export function verifyMidtransSignature(params: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  signatureKey: string;
}): boolean {
  const cfg = getMidtransConfig();
  if (!cfg.serverKey || !params.signatureKey) return false;

  const raw = `${params.orderId}${params.statusCode}${params.grossAmount}${cfg.serverKey}`;
  const expected = crypto.createHash('sha512').update(raw).digest('hex').toLowerCase();
  const provided = params.signatureKey.trim().toLowerCase();

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function mapMidtransStatus(
  transactionStatus: string | undefined,
  fraudStatus: string | undefined
): 'pending' | 'paid' | 'expired' | 'failed' {
  const st = (transactionStatus || '').toLowerCase();
  const fraud = (fraudStatus || '').toLowerCase();

  if (st === 'settlement') return 'paid';
  if (st === 'capture') {
    if (!fraud || fraud === 'accept') return 'paid';
    if (fraud === 'challenge') return 'pending';
    return 'failed';
  }
  if (st === 'pending' || st === 'authorize') return 'pending';
  if (st === 'expire') return 'expired';
  if (st === 'cancel' || st === 'deny' || st === 'failure') return 'failed';
  return 'pending';
}

export function extractMidtransChannelInfo(payload: MidtransTransactionStatusResponse): {
  bankCode: string | null;
  vaNumber: string | null;
  paymentMethod: string | null;
} {
  const paymentMethod = payload.payment_type ? payload.payment_type.toLowerCase() : null;

  if (Array.isArray(payload.va_numbers) && payload.va_numbers.length > 0) {
    const first = payload.va_numbers[0];
    return {
      bankCode: first.bank ? first.bank.toUpperCase() : null,
      vaNumber: first.va_number || null,
      paymentMethod,
    };
  }

  if (payload.permata_va_number) {
    return {
      bankCode: 'PERMATA',
      vaNumber: payload.permata_va_number,
      paymentMethod,
    };
  }

  if (payload.bill_key && payload.biller_code) {
    return {
      bankCode: 'MANDIRI',
      vaNumber: `${payload.biller_code}-${payload.bill_key}`,
      paymentMethod,
    };
  }

  if (payload.payment_code) {
    return {
      bankCode: (payload.store || paymentMethod || 'CSTORE').toUpperCase(),
      vaNumber: payload.payment_code,
      paymentMethod,
    };
  }

  if (paymentMethod) {
    return {
      bankCode: paymentMethod.toUpperCase(),
      vaNumber: null,
      paymentMethod,
    };
  }

  return { bankCode: null, vaNumber: null, paymentMethod: null };
}
