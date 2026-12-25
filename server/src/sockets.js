import { createHash, timingSafeEqual } from 'node:crypto'
import { Server } from 'socket.io'
import { verifySocketTicket } from './auth.js'
import { pool } from './db.js'
import { uuidSchema } from './http.js'

function tokenMatches(storedHash, token) {
  const suppliedHash = createHash('sha256').update(token).digest()
  const savedHash = Buffer.from(storedHash, 'hex')
  return savedHash.length === suppliedHash.length && timingSafeEqual(savedHash, suppliedHash)
}

export function createSocketServer(httpServer, allowedOrigins) {
  const io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
  })

  io.use(async (socket, next) => {
    const { staffTicket, orderId, trackingToken } = socket.handshake.auth || {}

    if (staffTicket) {
      try {
        const claims = verifySocketTicket(staffTicket)
        if (claims.kind !== 'staff_socket') {
          return next(new Error('Unauthorized'))
        }

        socket.data.staff = claims
        return next()
      } catch {
        return next(new Error('Unauthorized'))
      }
    }

    if (orderId && trackingToken) {
      const parsedOrderId = uuidSchema.safeParse(orderId)
      const parsedToken = uuidSchema.safeParse(trackingToken)
      if (!parsedOrderId.success || !parsedToken.success) {
        return next(new Error('Unauthorized'))
      }

      try {
        const result = await pool.query(
          `SELECT tracking_token_hash
           FROM orders
           WHERE id = $1`,
          [parsedOrderId.data],
        )
        const order = result.rows[0]

        if (order && tokenMatches(order.tracking_token_hash, parsedToken.data)) {
          socket.data.orderId = parsedOrderId.data
          return next()
        }
      } catch (error) {
        console.error('Could not verify a customer tracking socket:', error.message)
        return next(new Error('Order tracking is temporarily unavailable.'))
      }
    }

    return next(new Error('Unauthorized'))
  })

  io.on('connection', (socket) => {
    if (socket.data.staff) {
      socket.join(`restaurant:${socket.data.staff.restaurantId}`)
    } else if (socket.data.orderId) {
      socket.join(`order:${socket.data.orderId}`)
    }
  })

  return io
}
