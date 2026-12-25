import 'dotenv/config'
import { createServer } from 'node:http'
import app, { allowedOrigins } from './app.js'
import { pool } from './db.js'
import { createSocketServer } from './sockets.js'

const port = Number(process.env.PORT || 3001)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port number.')
}

const server = createServer(app)
const io = createSocketServer(server, allowedOrigins)
app.set('io', io)
app.set('pool', pool)

await pool.query('SELECT 1')
server.listen(port, () => {
  console.log(`Restaurant API and Socket.IO listening on port ${port}`)
})

async function stopServer(signal) {
  console.log(`${signal} received; closing the API server.`)
  io.close(async (error) => {
    if (error) {
      console.error('Could not close the API server cleanly:', error.message)
      process.exitCode = 1
    }
    try {
      await pool.end()
    } catch (closeError) {
      console.error('Could not close the PostgreSQL pool cleanly:', closeError.message)
      process.exitCode = 1
    }
  })
}

process.on('SIGINT', () => stopServer('SIGINT'))
process.on('SIGTERM', () => stopServer('SIGTERM'))
