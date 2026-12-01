export type Role = "patient" | "doctor" | "admin";
export type ApptType = "in_person" | "video";
export type ApptStatus =
  | "pending_payment"
  | "confirmed"
  | "completed"
  | "cancelled"
  | "no_show";
export type PaymentStatus = "unpaid" | "paid" | "refunded" | "failed";

export interface Profile {
  id: string;
  role: Role;
  full_name: string;
  phone: string | null;
  avatar_url: string | null;
}

export interface Doctor {
  id: number;
  profile_id: string | null;
  slug: string;
  name: string;
  specialty: string;
  qualification: string;
  experience: number;
  fee: number;
  online_fee: number | null;
  rating: number;
  reviews_count: number;
  area: string;
  clinic: string;
  address: string;
  phone: string;
  gender: string;
  bio: string;
  photo: string;
  source: string;
  languages: string[];
  verified: boolean;
  accepting_online: boolean;
  is_featured: boolean;
  featured_until: string | null;
}

export interface Availability {
  id: number;
  doctor_id: number;
  weekday: number;
  start_time: string;
  end_time: string;
  slot_minutes: number;
  type: ApptType;
  active: boolean;
}

export interface Appointment {
  id: number;
  doctor_id: number;
  patient_id: string;
  slot_start: string;
  slot_end: string;
  type: ApptType;
  status: ApptStatus;
  fee: number;
  commission: number;
  payment_status: PaymentStatus;
  payment_ref: string | null;
  patient_name: string;
  patient_phone: string;
  notes: string;
  created_at: string;
  doctor?: Doctor;
}
