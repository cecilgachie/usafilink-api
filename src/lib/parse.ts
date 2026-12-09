import type { ZodType } from 'zod'
import { badRequest } from './errors.js'

/** Validate untrusted input (body, query, params). Throws a 400 AppError with field details. */
export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) {
    throw badRequest(
      'Some fields are invalid',
      result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    )
  }
  return result.data
}