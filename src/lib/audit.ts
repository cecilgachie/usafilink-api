import { adminClient } from './supabase.js'
import { logger } from './logger.js'

/** Records a privileged action. Failure to audit is logged loudly but never hides the action's result. */
export async function audit(actorId: string, action: string, targetType: string, targetId: string | null, details: Record<string, unknown> = {}) {
  const { error } = await adminClient.from('audit_log').insert({ actor_id: actorId, action, target_type: targetType, target_id: targetId, details })
  if (error) logger.error({ err: error, action, targetType, targetId }, 'audit log write failed')
}