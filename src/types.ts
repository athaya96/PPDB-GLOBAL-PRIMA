export type UserRole = 'admin' | 'applicant';
export type AdminLevel = 'super_admin' | 'staff_admin';

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  admin_level?: AdminLevel | null;
  is_active: number;
}

export interface StudentProfile {
  id: number;
  user_id: number;
  phone_number: string | null;
  whatsapp_number: string | null;
  address_summary: string | null;
  avatar_path?: string | null;
}

export interface PpdbPeriod {
  id: number;
  name: string;
  academic_year: string;
  start_date: string;
  end_date: string;
  registration_fee: number;
  description: string | null;
  is_active: number;
}

export interface Major {
  id: number;
  code: string;
  name: string;
  description: string | null;
  quota: number;
  is_active: number;
}

export type RegistrationStatus = 'draft' | 'submitted' | 'under_review' | 'revision' | 'approved' | 'rejected';
export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'failed';
export type ExamStatus = 'not_scheduled' | 'scheduled' | 'completed' | 'absent';
export type DocumentStatus = 'pending' | 'valid' | 'invalid';
export type SelectionResultStatus = 'passed' | 'failed' | 'pending';

export interface Registration {
  id: number;
  user_id: number;
  ppdb_period_id: number;
  major_id: number | null;
  registration_code: string | null;
  status: RegistrationStatus;
  current_step: number;
  submitted_at: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  major_code?: string;
  major_name?: string;
  student_name?: string;
  email?: string;
  user_phone?: string;
  nisn?: string;
  previous_school?: string;
  period_name?: string;
  academic_year?: string;
  registration_fee?: number;
  payment_status?: string;
  receipt_number?: string | null;
}

export interface StudentData {
  id?: number;
  registration_id?: number;
  nik: string;
  kk_number: string;
  nisn: string;
  full_name: string;
  birth_place: string;
  birth_date: string;
  gender: 'L' | 'P';
  religion: string;
  phone: string;
  address: string;
  postal_code: string;
  previous_school: string;
  graduation_year: number;
}

export interface ParentData {
  id?: number;
  registration_id?: number;
  father_name: string;
  father_nik: string;
  father_occupation: string;
  father_phone: string;
  father_income: string;
  mother_name: string;
  mother_nik: string;
  mother_occupation: string;
  mother_phone: string;
  mother_income: string;
  guardian_name: string;
  guardian_relation: string;
  guardian_phone: string;
  parent_address: string;
}

export interface StudentDocument {
  id: number;
  registration_id: number;
  document_type: 'kk' | 'akta_kelahiran' | 'ijazah_skl' | 'pas_foto';
  file_path: string;
  original_name: string;
  mime_type: string;
  file_size: number;
  status: DocumentStatus;
  admin_note: string | null;
  uploaded_at: string;
}

export interface VerificationLog {
  id: number;
  registration_id: number;
  verified_by: number;
  verifier_name?: string;
  previous_status: string;
  new_status: string;
  notes: string | null;
  verified_at: string;
}

export interface Payment {
  id: number;
  registration_id: number;
  invoice_number: string;
  bank_code: string;
  va_number: string;
  amount: number;
  status: PaymentStatus;
  payment_gateway?: string;
  payment_method?: string | null;
  snap_token?: string | null;
  snap_redirect_url?: string | null;
  midtrans_transaction_id?: string | null;
  midtrans_transaction_status?: string | null;
  external_reference: string | null;
  expired_at: string;
  paid_at: string | null;
  created_at: string;
  registration_code?: string;
  student_name?: string;
  major_name?: string;
}

export interface MidtransClientMeta {
  configured: boolean;
  isProduction: boolean;
  clientKey: string | null;
  snapJsUrl: string;
}

export interface PaymentLog {
  id: number;
  payment_id: number;
  event_type: string;
  status: string;
  idempotency_key: string | null;
  payload: string | null;
  ip_address: string | null;
  created_at: string;
  invoice_number?: string;
  va_number?: string;
}

export interface RegistrationReceipt {
  id: number;
  registration_id: number;
  payment_id: number;
  receipt_number: string;
  file_format: 'png' | 'jpg';
  verification_token: string;
  issued_at: string;
}

export interface ExamParticipant {
  id: number;
  exam_schedule_id: number;
  registration_id: number;
  seat_number: string | null;
  status: ExamStatus;
  attended_at: string | null;
  notes: string | null;
  registration_code?: string;
  student_name?: string;
  major_name?: string;
  receipt_number?: string;
  schedule_title?: string;
  title?: string;
  exam_date?: string;
  start_time?: string;
  end_time?: string;
  location?: string;
  schedule_notes?: string | null;
}

export interface ExamSchedule {
  id: number;
  ppdb_period_id: number;
  period_name?: string;
  title: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  location: string;
  capacity: number;
  notes: string | null;
  assigned_count?: number;
  participants?: ExamParticipant[];
}

export interface AppNotification {
  id: number;
  user_id: number;
  title: string;
  message: string;
  type: string;
  action_url: string | null;
  read_at: string | null;
  created_at: string;
}

export type PublicRoute = 'home' | 'info' | 'majors' | 'fees' | 'faq' | 'login' | 'register' | 'forgot-password';
export type ApplicantRoute =
  | 'dashboard'
  | 'profile'
  | 'form'
  | 'verification'
  | 'payment'
  | 'receipt'
  | 'exam'
  | 'selection'
  | 'notifications';

export type AdminRoute =
  | 'dashboard'
  | 'registrations'
  | 'verification-queue'
  | 'payments'
  | 'receipts'
  | 'exams'
  | 'graduation'
  | 'reports'
  | 'settings'
  | 'admins';
