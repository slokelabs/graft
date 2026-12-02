import type { Context } from 'hono'
import type { z } from 'zod'
import { badRequest } from './errors'

export async function parseBody<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.output<S>> {
  let json: unknown
  try {
    json = await c.req.json()
  }
  catch {
    throw badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(json)
  if (!result.success) {
    throw badRequest('Invalid request body', result.error.flatten())
  }
  return result.data as z.output<S>
}
