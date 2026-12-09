import type { SupabaseClient } from '@supabase/supabase-js'

export type UserRole = 'customer' | 'provider' | 'admin'

export interface AuthContext {
  userId: string
  role: UserRole
  marketId: string
  /** Supabase client acting AS this user, so Row Level Security applies */
  db: SupabaseClient
  profile: Record<string, unknown>
}