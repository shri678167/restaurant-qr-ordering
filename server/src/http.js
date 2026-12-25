import { z } from 'zod'

export async function rollbackTransaction(client, originalError) {
  try {
    await client.query('ROLLBACK')
  } catch (rollbackError) {
    console.error('PostgreSQL transaction rollback failed:', rollbackError.message)
  }
  throw originalError
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function validate(schema, source = 'body') {
  return (request, response, next) => {
    const result = schema.safeParse(request[source])

    if (!result.success) {
      return response.status(400).json({
        error: 'Please check the submitted information.',
        details: result.error.flatten().fieldErrors,
      })
    }

    request.validated = result.data
    return next()
  }
}

export function asyncRoute(handler) {
  return (request, response, next) =>
    Promise.resolve(handler(request, response, next)).catch(next)
}

export const uuidSchema = z.string().uuid()
