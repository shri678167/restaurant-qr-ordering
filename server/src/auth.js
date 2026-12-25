import 'dotenv/config'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { pool } from './db.js'

export const SESSION_COOKIE = 'restaurant_session'
const SESSION_DURATION = 8 * 60 * 60 * 1000
const JWT_SECRET = process.env.JWT_SECRET

if (
  !JWT_SECRET ||
  JWT_SECRET.length < 32 ||
  JWT_SECRET === 'replace-with-a-random-secret-of-at-least-32-characters'
) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 characters.')
}

export function issueSession(staff) {
  return jwt.sign(
    {
      sub: staff.id,
      restaurantId: staff.restaurant_id,
      role: staff.role,
      email: staff.email,
      kind: 'staff_session',
    },
    JWT_SECRET,
    { expiresIn: '8h', issuer: 'saffron-sage' },
  )
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api',
    maxAge: SESSION_DURATION,
  }
}

export async function requireStaff(request, response, next) {
  const token = request.cookies?.[SESSION_COOKIE]

  if (!token) {
    return response.status(401).json({ error: 'Please sign in to continue.' })
  }

  let claims
  try {
    claims = jwt.verify(token, JWT_SECRET, { issuer: 'saffron-sage' })
    if (claims.kind !== 'staff_session') {
      return response.status(401).json({ error: 'Your session is not valid.' })
    }
  } catch {
    return response.status(401).json({ error: 'Your session has expired. Please sign in again.' })
  }

  const result = await pool.query(
    `SELECT id, restaurant_id, email, role
     FROM staff_users
     WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE`,
    [claims.sub, claims.restaurantId],
  )
  const staff = result.rows[0]
  if (!staff) {
    return response.status(401).json({ error: 'This staff account is no longer active.' })
  }

  request.staff = {
    id: staff.id,
    restaurantId: staff.restaurant_id,
    role: staff.role,
    email: staff.email,
  }
  return next()
}

export function allowRoles(...roles) {
  return (request, response, next) => {
    if (!request.staff || !roles.includes(request.staff.role)) {
      return response.status(403).json({ error: 'Your staff role cannot perform this action.' })
    }

    return next()
  }
}

export function createSocketTicket(staff) {
  return jwt.sign(
    {
      sub: staff.id,
      restaurantId: staff.restaurantId,
      role: staff.role,
      kind: 'staff_socket',
    },
    JWT_SECRET,
    { expiresIn: '5m', issuer: 'saffron-sage' },
  )
}

export function verifySocketTicket(token) {
  return jwt.verify(token, JWT_SECRET, { issuer: 'saffron-sage' })
}

export async function verifyPassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash)
}

