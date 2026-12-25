import 'dotenv/config'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import express from 'express'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import helmet from 'helmet'
import { HttpError } from './http.js'
import publicRoutes from './public-routes.js'
import staffRoutes from './staff-routes.js'

export const allowedOrigins = (process.env.CLIENT_ORIGINS ||
  'http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

const app = express()
const distPath = fileURLToPath(new URL('../../dist/', import.meta.url))

app.disable('x-powered-by')
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'connect-src': ["'self'", 'ws:', 'wss:'],
        'font-src': ["'self'", 'https:', 'data:'],
        'img-src': ["'self'", 'data:', 'https://images.unsplash.com'],
        'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      },
    },
  }),
)
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true)
      }
      return callback(new HttpError(403, 'This website origin is not allowed.'))
    },
    credentials: true,
  }),
)
app.use(express.json({ limit: '16kb' }))
app.use(cookieParser())

app.get(
  '/api/health',
  async (request, response, next) => {
    try {
      await request.app.get('pool').query('SELECT 1')
      return response.json({ status: 'ok', database: 'connected' })
    } catch (error) {
      return next(error)
    }
  },
)
app.use('/api', publicRoutes)
app.use('/api/staff', staffRoutes)

if (existsSync(distPath)) {
  app.use(express.static(distPath))
  app.get(/.*/, (request, response, next) => {
    if (request.path.startsWith('/api')) {
      return next(new HttpError(404, 'API endpoint was not found.'))
    }
    return response.sendFile(path.join(distPath, 'index.html'))
  })
}

app.use((request, response) => {
  response.status(404).json({ error: 'Page was not found.' })
})

app.use((error, request, response, next) => {
  if (response.headersSent) {
    return next(error)
  }

  const status = Number.isInteger(error.status) ? error.status : 500
  if (status >= 500) {
    console.error(error)
  }
  return response.status(status).json({
    error: status >= 500 ? 'Something went wrong. Please try again.' : error.message,
  })
})

export default app
