import 'dotenv/config'
import bcrypt from 'bcryptjs'
import { pool } from '../src/db.js'

try {
  const email = process.env.STAFF_EMAIL?.trim().toLowerCase()
  const password = process.env.STAFF_PASSWORD
  const role = process.env.STAFF_ROLE

  if (!email || !password || !role) {
    throw new Error('Set STAFF_EMAIL, STAFF_PASSWORD, and STAFF_ROLE in your ignored .env file first.')
  }
  if (!['chef', 'head_chef', 'cashier'].includes(role)) {
    throw new Error('STAFF_ROLE must be chef, head_chef, or cashier.')
  }
  if (password.length < 12) {
    throw new Error('Staff passwords must contain at least 12 characters.')
  }

  const restaurantResult = await pool.query(
    'SELECT id FROM restaurants WHERE slug = $1',
    [process.env.DEFAULT_RESTAURANT_SLUG || 'saffron-and-sage'],
  )
  if (!restaurantResult.rows[0]) {
    throw new Error('Restaurant is missing. Run npm.cmd run db:setup first.')
  }

  const passwordHash = await bcrypt.hash(password, 12)
  const result = await pool.query(
    `INSERT INTO staff_users (restaurant_id, email, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (restaurant_id, email) DO NOTHING
     RETURNING email, role`,
    [restaurantResult.rows[0].id, email, passwordHash, role],
  )
  if (!result.rows[0]) {
    throw new Error('That staff email already exists for this restaurant.')
  }

  console.log(`Created ${result.rows[0].role} login for ${result.rows[0].email}.`)
} catch (error) {
  console.error('Could not create the staff account:', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
