import { AppError } from '../lib/errors.js'

export const PROVIDER_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'suspended'] as const
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number]

export const PRICING_UNITS = ['fixed', 'per_hour', 'per_kg', 'per_item'] as const
export type PricingUnit = (typeof PRICING_UNITS)[number]

export const DOCUMENT_TYPES = ['national_id', 'selfie', 'reference_letter', 'good_conduct'] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]

/** Documents an application cannot be submitted without. The others are optional. */
export const REQUIRED_DOCUMENTS: readonly DocumentType[] = ['national_id', 'selfie']
export const IMAGE_ONLY_DOCUMENTS: readonly DocumentType[] = ['selfie']

/** Statuses in which the application content (documents) may still be changed. */
export const EDITABLE_STATUSES: readonly ProviderStatus[] = ['draft', 'rejected']

// ---------- Completeness ----------
export interface Step { key: 'profile' | 'services' | 'zones' | 'availability' | 'documents'; label: string; done: boolean }

export interface CompletenessInput {
  displayName: string
  bio: string
  activeServiceCount: number
  zoneCount: number
  windowCount: number
  documentTypes: readonly string[]
}

export function computeSteps(i: CompletenessInput): Step[] {
  return [
    { key: 'profile', label: 'Profile', done: i.displayName.trim().length >= 2 && i.bio.trim().length >= 20 },
    { key: 'services', label: 'Services and prices', done: i.activeServiceCount >= 1 },
    { key: 'zones', label: 'Service areas', done: i.zoneCount >= 1 },
    { key: 'availability', label: 'Availability', done: i.windowCount >= 1 },
    { key: 'documents', label: 'Verification documents', done: REQUIRED_DOCUMENTS.every((d) => i.documentTypes.includes(d)) },
  ]
}

// ---------- Availability ----------
export interface AvailabilityWindow { weekday: number; startMinute: number; endMinute: number }

export const MAX_WINDOWS_PER_DAY = 4
export const MINUTE_STEP = 15

/** Returns a human message for the first problem found, or null when valid. */
export function validateWindows(windows: readonly AvailabilityWindow[]): string | null {
  const byDay = new Map<number, AvailabilityWindow[]>()
  for (const w of windows) {
    if (!Number.isInteger(w.weekday) || w.weekday < 1 || w.weekday > 7) return 'Weekday must be 1 (Monday) to 7 (Sunday)'
    if (!Number.isInteger(w.startMinute) || !Number.isInteger(w.endMinute)) return 'Times must be whole minutes'
    if (w.startMinute < 0 || w.endMinute > 1440) return 'Times must be within one day'
    if (w.endMinute <= w.startMinute) return 'Each window must end after it starts'
    if (w.startMinute % MINUTE_STEP !== 0 || w.endMinute % MINUTE_STEP !== 0) return `Times must be in ${MINUTE_STEP}-minute steps`
    byDay.set(w.weekday, [...(byDay.get(w.weekday) ?? []), w])
  }
  for (const list of byDay.values()) {
    if (list.length > MAX_WINDOWS_PER_DAY) return `At most ${MAX_WINDOWS_PER_DAY} time windows per day`
    const sorted = [...list].sort((a, b) => a.startMinute - b.startMinute)
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.startMinute < sorted[i - 1]!.endMinute) return 'Time windows on the same day must not overlap'
    }
  }
  return null
}

// ---------- Uploaded files: trust the bytes, not the filename or browser ----------
export interface SniffedFile { mime: 'image/jpeg' | 'image/png' | 'application/pdf'; ext: 'jpg' | 'png' | 'pdf'; isImage: boolean }

export function sniffFileType(buf: Buffer): SniffedFile | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg', isImage: true }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png', isImage: true }
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf', isImage: false }
  return null
}

/** A safe display name for a user-supplied filename. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file'
  return base.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file'
}

// ---------- Admin review ----------
export type ReviewDecision = 'approve' | 'reject' | 'suspend' | 'reinstate'

const REVIEW: Record<ProviderStatus, Partial<Record<ReviewDecision, ProviderStatus>>> = {
  draft: {},
  pending: { approve: 'approved', reject: 'rejected' },
  approved: { suspend: 'suspended' },
  rejected: {},
  suspended: { reinstate: 'approved' },
}

/** Returns the new status, or throws if this decision is not allowed from the current status. */
export function reviewTransition(current: ProviderStatus, decision: ReviewDecision): ProviderStatus {
  const next = REVIEW[current][decision]
  if (!next) throw new AppError(409, 'INVALID_REVIEW', `You cannot ${decision} an application that is ${current}`)
  return next
}

export const decisionNeedsNote = (d: ReviewDecision) => d === 'reject' || d === 'suspend'