import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pool } from '../src/db.js'

const schemaPath = fileURLToPath(new URL('../database/schema.sql', import.meta.url))
const seedPath = fileURLToPath(new URL('../database/seed.sql', import.meta.url))

try {
  await pool.query(await readFile(schemaPath, 'utf8'))
  await pool.query(await readFile(seedPath, 'utf8'))
  console.log('Database tables and sample restaurant menu are ready.')
} catch (error) {
  console.error('Database setup failed:', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
