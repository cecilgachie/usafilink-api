import { AppError } from '../lib/errors.js'

export const BOOKING_STATUSES = [
  'REQUESTED', 'MATCHING', 'ASSIGNED', 'ACCEPTED', 'CONFIRMED',
  'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'DISPUTED',
] as const
export type BookingStatus = (typeof BOOKING_STATUSES)[number]

/** 'system' = automated jobs (matching, timeouts), never an HTTP caller. */
export type Actor = 'customer' | 'provider' | 'admin' | 'system'

/**
 * Who may move a booking from one status to another. This table is the single
 * source of truth for PRD section 7 and docs/OPEN_DECISIONS items 1 and 2
 * (still PROPOSED: change the table, not the code around it).
 * Anything not listed is forbidden.
 */
const TRANSITIONS: Record<BookingStatus, Partial<Record<BookingStatus, readonly Actor[]>>> = {
  REQUESTED:   { MATCHING: ['system', 'admin'], CANCELLED: ['customer', 'admin'] },
  MATCHING:    { ASSIGNED: ['system', 'admin'], CANCELLED: ['customer', 'admin', 'system'] },
  ASSIGNED:    { ACCEPTED: ['provider', 'admin'], MATCHING: ['provider', 'system', 'admin'], CANCELLED: ['customer', 'admin'] },
  ACCEPTED:    { CONFIRMED: ['system', 'admin'], CANCELLED: ['customer', 'provider', 'admin'] },
  CONFIRMED:   { IN_PROGRESS: ['provider', 'admin'], CANCELLED: ['customer', 'provider', 'admin'] },
  IN_PROGRESS: { COMPLETED: ['provider', 'customer', 'admin'], DISPUTED: ['customer', 'provider', 'admin'] },
  COMPLETED:   { DISPUTED: ['customer', 'admin'] },
  CANCELLED:   {},
  DISPUTED:    { COMPLETED: ['admin'], CANCELLED: ['admin'] },
}

export function allowedActors(from: BookingStatus, to: BookingStatus): readonly Actor[] {
  return TRANSITIONS[from][to] ?? []
}

/** Statuses an actor may move this booking to right now (drives which buttons the UI shows). */
export function nextStatuses(from: BookingStatus, actor: Actor): BookingStatus[] {
  return (Object.entries(TRANSITIONS[from]) as [BookingStatus, readonly Actor[]][])
    .filter(([, actors]) => actors.includes(actor))
    .map(([to]) => to)
}

/** Admin actions and any cancellation/dispute must carry a reason for the audit trail. */
export function requiresReason(to: BookingStatus, actor: Actor): boolean {
  return actor === 'admin' || to === 'CANCELLED' || to === 'DISPUTED'
}

export interface TransitionRequest {
  from: BookingStatus
  to: BookingStatus
  actor: Actor
  reason?: string
}

/** Throws an AppError unless the transition is valid for this actor. */
export function assertTransition({ from, to, actor, reason }: TransitionRequest): void {
  if (allowedActors(from, to).length === 0) {
    throw new AppError(409, 'INVALID_TRANSITION', `A booking cannot move from ${from} to ${to}`)
  }
  if (!allowedActors(from, to).includes(actor)) {
    throw new AppError(403, 'TRANSITION_NOT_ALLOWED', `A ${actor} cannot move a booking from ${from} to ${to}`)
  }
  if (requiresReason(to, actor) && !reason?.trim()) {
    throw new AppError(400, 'REASON_REQUIRED', 'A reason is required for this change')
  }
}