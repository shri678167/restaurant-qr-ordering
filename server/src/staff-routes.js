import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import QRCode from 'qrcode'
import { z } from 'zod'
import { pool } from './db.js'
import {
  allowRoles,
  createSocketTicket,
  issueSession,
  requireStaff,
  SESSION_COOKIE,
  sessionCookieOptions,
  verifyPassword,
} from './auth.js'
import {
  asyncRoute,
  HttpError,
  rollbackTransaction,
  validate,
  uuidSchema,
} from './http.js'

const router = Router()
const restaurantSlug = process.env.DEFAULT_RESTAURANT_SLUG || 'saffron-and-sage'
const staffRoles = ['chef', 'head_chef', 'cashier']

const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(200),
  })
  .strict()

const statusSchema = z
  .object({
    status: z.enum(['accepted', 'preparing', 'ready', 'completed', 'cancelled']),
  })
  .strict()

const assignmentSchema = z.object({ staffId: z.string().uuid() }).strict()
const paymentSchema = z.object({ method: z.enum(['cash', 'upi', 'card']) }).strict()

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Please try again later.' },
})

const orderFilterSchema = z
  .object({
    status: z.enum(['pending', 'accepted', 'preparing', 'ready', 'completed', 'cancelled']).optional(),
    paymentStatus: z.enum(['unpaid', 'paid', 'refunded']).optional(),
    limit: z.string().regex(/^\d{1,3}$/).optional(),
  })
  .strict()

function setSessionCookie(response, staff) {
  response.cookie(SESSION_COOKIE, issueSession(staff), sessionCookieOptions())
}

async function findOrder(client, restaurantId, orderId, lock = false) {
  const result = await client.query(
    `SELECT
       orders.id,
       orders.order_number,
       orders.status,
       orders.payment_status,
       orders.payment_method,
       orders.order_type,
       orders.total,
       orders.created_at,
       orders.updated_at,
       orders.assigned_to,
       restaurant_tables.table_number,
       customers.name AS customer_name,
       customers.phone AS customer_phone
     FROM orders
     JOIN customers ON customers.id = orders.customer_id
     LEFT JOIN restaurant_tables ON restaurant_tables.id = orders.table_id
     WHERE orders.id = $1 AND orders.restaurant_id = $2
     ${lock ? 'FOR UPDATE OF orders' : ''}`,
    [orderId, restaurantId],
  )
  return result.rows[0]
}

function orderResponse(order) {
  return {
    id: order.id,
    orderNumber: String(order.order_number),
    status: order.status,
    paymentStatus: order.payment_status,
    paymentMethod: order.payment_method,
    orderType: order.order_type,
    tableNumber: order.table_number,
    customerName: order.customer_name,
    customerPhone: order.customer_phone,
    total: Number(order.total),
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    assignedTo: order.assigned_to,
    items: order.items || [],
  }
}

async function getOrders({ restaurantId, status, paymentStatus, limit = 100 }) {
  const values = [restaurantId]
  const filters = ['orders.restaurant_id = $1']
  if (status) {
    values.push(status)
    filters.push(`orders.status = $${values.length}`)
  }
  if (paymentStatus) {
    values.push(paymentStatus)
    filters.push(`orders.payment_status = $${values.length}`)
  }
  values.push(limit)

  const result = await pool.query(
    `SELECT
       orders.id,
       orders.order_number,
       orders.status,
       orders.payment_status,
       orders.payment_method,
       orders.order_type,
       orders.total,
       orders.created_at,
       orders.updated_at,
       orders.assigned_to,
       restaurant_tables.table_number,
       customers.name AS customer_name,
       customers.phone AS customer_phone,
       COALESCE(
         (
           SELECT json_agg(
             json_build_object(
               'name', order_items.name_snapshot,
               'quantity', order_items.quantity,
               'unitPrice', order_items.unit_price,
               'lineTotal', order_items.line_total
             )
             ORDER BY order_items.created_at
           )
           FROM order_items
           WHERE order_items.order_id = orders.id
         ),
         '[]'::JSON
       ) AS items
     FROM orders
     JOIN customers ON customers.id = orders.customer_id
     LEFT JOIN restaurant_tables ON restaurant_tables.id = orders.table_id
     WHERE ${filters.join(' AND ')}
     ORDER BY orders.created_at DESC
     LIMIT $${values.length}`,
    values,
  )

  return result.rows.map(orderResponse)
}

router.post(
  '/login',
  loginLimiter,
  validate(loginSchema),
  asyncRoute(async (request, response) => {
    const { email, password } = request.validated
    const restaurantResult = await pool.query(
      'SELECT id FROM restaurants WHERE slug = $1',
      [restaurantSlug],
    )
    const restaurant = restaurantResult.rows[0]
    if (!restaurant) {
      throw new HttpError(503, 'The restaurant has not been set up yet.')
    }

    const result = await pool.query(
      `SELECT id, restaurant_id, email, password_hash, role
       FROM staff_users
       WHERE restaurant_id = $1 AND email = $2 AND is_active = TRUE`,
      [restaurant.id, email.toLowerCase()],
    )
    const staff = result.rows[0]
    const passwordMatches = staff
      ? await verifyPassword(password, staff.password_hash)
      : await bcrypt.compare(
          password,
          '$2a$12$w8fY.jTavJ0yN/lvTSJ8E.1ePVOlHTxwPpMtrA4Wi2FmpuqyQS/XG',
        )

    if (!staff || !passwordMatches) {
      throw new HttpError(401, 'Email or password is incorrect.')
    }

    setSessionCookie(response, staff)
    response.json({
      staff: {
        id: staff.id,
        email: staff.email,
        role: staff.role,
        restaurantId: staff.restaurant_id,
      },
    })
  }),
)

router.post('/logout', (request, response) => {
  const clearOptions = sessionCookieOptions()
  delete clearOptions.maxAge
  response.clearCookie(SESSION_COOKIE, clearOptions)
  response.status(204).end()
})

router.use(requireStaff)

router.get('/me', (request, response) => {
  response.json({ staff: request.staff })
})

router.get('/socket-token', (request, response) => {
  response.json({ token: createSocketTicket(request.staff) })
})

router.get(
  '/orders',
  allowRoles(...staffRoles),
  asyncRoute(async (request, response) => {
    const parsed = orderFilterSchema.safeParse(request.query)
    if (!parsed.success) {
      throw new HttpError(400, 'Order filters are not valid.')
    }

    const orders = await getOrders({
      restaurantId: request.staff.restaurantId,
      status: parsed.data.status,
      paymentStatus: parsed.data.paymentStatus,
      limit: Math.min(Number(parsed.data.limit || 100), 100),
    })
    response.json({ orders })
  }),
)

router.patch(
  '/orders/:id/status',
  allowRoles('chef', 'head_chef', 'cashier'),
  validate(statusSchema),
  asyncRoute(async (request, response) => {
    const parsedId = uuidSchema.safeParse(request.params.id)
    if (!parsedId.success) {
      throw new HttpError(400, 'Order ID is not valid.')
    }

    const nextStatus = request.validated.status
    const roleTransitions = {
      chef: { accepted: ['pending'], preparing: ['accepted'], ready: ['preparing'] },
      head_chef: {
        accepted: ['pending'],
        preparing: ['accepted'],
        ready: ['preparing'],
        completed: ['ready'],
      },
      cashier: { completed: ['ready'], cancelled: ['pending', 'accepted'] },
    }
    const allowedFrom = roleTransitions[request.staff.role]?.[nextStatus]
    if (!allowedFrom) {
      throw new HttpError(403, 'Your staff role cannot make that status change.')
    }

    const client = await pool.connect()
    let order
    try {
      await client.query('BEGIN')
      const current = await findOrder(
        client,
        request.staff.restaurantId,
        parsedId.data,
        true,
      )
      if (!current) {
        throw new HttpError(404, 'Order was not found.')
      }
      if (current.status === nextStatus) {
        await client.query('COMMIT')
        return response.json({ order: orderResponse(current) })
      }
      if (!allowedFrom.includes(current.status)) {
        throw new HttpError(409, `Order cannot move from ${current.status} to ${nextStatus}.`)
      }
      if (nextStatus === 'completed' && current.payment_status !== 'paid') {
        throw new HttpError(409, 'Record payment before completing this order.')
      }
      if (request.staff.role === 'chef' && current.assigned_to && current.assigned_to !== request.staff.id) {
        throw new HttpError(403, 'This order is assigned to another chef.')
      }

      const assignment =
        request.staff.role === 'chef' && nextStatus === 'accepted'
          ? request.staff.id
          : current.assigned_to
      const updated = await client.query(
        `UPDATE orders
         SET status = $1, assigned_to = $2, updated_at = NOW()
         WHERE id = $3 AND restaurant_id = $4
         RETURNING status, payment_status, updated_at`,
        [nextStatus, assignment, parsedId.data, request.staff.restaurantId],
      )
      await client.query(
        `INSERT INTO order_events (order_id, staff_user_id, event_type, details)
         VALUES ($1, $2, 'status_changed', $3::JSONB)`,
        [
          parsedId.data,
          request.staff.id,
          JSON.stringify({ from: current.status, to: updated.rows[0].status }),
        ],
      )
      order = {
        ...current,
        ...updated.rows[0],
        assigned_to: assignment,
      }
      await client.query('COMMIT')
    } catch (error) {
      await rollbackTransaction(client, error)
    } finally {
      client.release()
    }

    const responseOrder = orderResponse(order)
    const io = request.app.get('io')
    io.to(`restaurant:${request.staff.restaurantId}`).emit('order:updated', responseOrder)
    io.to(`order:${order.id}`).emit('order:updated', responseOrder)
    return response.json({ order: responseOrder })
  }),
)

router.patch(
  '/orders/:id/assignment',
  allowRoles('head_chef'),
  validate(assignmentSchema),
  asyncRoute(async (request, response) => {
    const parsedId = uuidSchema.safeParse(request.params.id)
    if (!parsedId.success) {
      throw new HttpError(400, 'Order ID is not valid.')
    }

    const client = await pool.connect()
    let order
    try {
      await client.query('BEGIN')
      const current = await findOrder(
        client,
        request.staff.restaurantId,
        parsedId.data,
        true,
      )
      if (!current || current.status === 'completed' || current.status === 'cancelled') {
        throw new HttpError(404, 'An active order was not found.')
      }

      const chefResult = await client.query(
        `SELECT id
         FROM staff_users
         WHERE id = $1
           AND restaurant_id = $2
           AND role = 'chef'
           AND is_active = TRUE`,
        [request.validated.staffId, request.staff.restaurantId],
      )
      if (!chefResult.rows[0]) {
        throw new HttpError(400, 'Choose an active chef from this restaurant.')
      }

      const updated = await client.query(
        `UPDATE orders
         SET assigned_to = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING assigned_to, status, payment_status, updated_at`,
        [request.validated.staffId, parsedId.data],
      )
      await client.query(
        `INSERT INTO order_events (order_id, staff_user_id, event_type, details)
         VALUES ($1, $2, 'order_assigned', $3::JSONB)`,
        [
          parsedId.data,
          request.staff.id,
          JSON.stringify({ staffId: request.validated.staffId }),
        ],
      )
      order = { ...current, ...updated.rows[0] }
      await client.query('COMMIT')
    } catch (error) {
      await rollbackTransaction(client, error)
    } finally {
      client.release()
    }

    const responseOrder = orderResponse(order)
    request.app
      .get('io')
      .to(`restaurant:${request.staff.restaurantId}`)
      .emit('order:updated', responseOrder)
    response.json({ order: responseOrder })
  }),
)

router.get(
  '/chefs',
  allowRoles('head_chef'),
  asyncRoute(async (request, response) => {
    const result = await pool.query(
      `SELECT id, email
       FROM staff_users
       WHERE restaurant_id = $1 AND role = 'chef' AND is_active = TRUE
       ORDER BY email`,
      [request.staff.restaurantId],
    )
    response.json({ chefs: result.rows })
  }),
)

router.get(
  '/kitchen-summary',
  allowRoles('head_chef'),
  asyncRoute(async (request, response) => {
    const countsResult = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending')::INTEGER AS pending,
         COUNT(*) FILTER (WHERE status = 'accepted')::INTEGER AS accepted,
         COUNT(*) FILTER (WHERE status = 'preparing')::INTEGER AS preparing,
         COUNT(*) FILTER (WHERE status = 'ready')::INTEGER AS ready,
         COUNT(*) FILTER (WHERE status = 'completed')::INTEGER AS completed_today,
         ROUND(
           AVG(
             EXTRACT(EPOCH FROM (ready_event.created_at - orders.created_at)) / 60
           ) FILTER (WHERE ready_event.created_at IS NOT NULL),
           1
         ) AS average_minutes_to_ready
       FROM orders
       LEFT JOIN LATERAL (
         SELECT created_at
         FROM order_events
         WHERE order_events.order_id = orders.id
           AND event_type = 'status_changed'
           AND details->>'to' = 'ready'
         ORDER BY created_at
         LIMIT 1
       ) ready_event ON TRUE
       WHERE orders.restaurant_id = $1
         AND (orders.status <> 'completed' OR orders.updated_at::DATE = CURRENT_DATE)`,
      [request.staff.restaurantId],
    )
    const activityResult = await pool.query(
      `SELECT
         order_events.id,
         order_events.event_type,
         order_events.details,
         order_events.created_at,
         staff_users.email AS staff_email,
         orders.order_number
       FROM order_events
       JOIN orders ON orders.id = order_events.order_id
       LEFT JOIN staff_users ON staff_users.id = order_events.staff_user_id
       WHERE orders.restaurant_id = $1
       ORDER BY order_events.created_at DESC
       LIMIT 15`,
      [request.staff.restaurantId],
    )

    response.json({
      summary: countsResult.rows[0],
      activity: activityResult.rows,
    })
  }),
)

router.get(
  '/tables',
  allowRoles('head_chef'),
  asyncRoute(async (request, response) => {
    const result = await pool.query(
      `SELECT id, table_number, qr_token
       FROM restaurant_tables
       WHERE restaurant_id = $1 AND is_active = TRUE
       ORDER BY table_number`,
      [request.staff.restaurantId],
    )
    const appUrl = process.env.PUBLIC_APP_URL || 'http://localhost:5173'
    const tables = await Promise.all(
      result.rows.map(async (table) => {
        const menuUrl = new URL('/', appUrl)
        menuUrl.searchParams.set('table', table.qr_token)
        return {
          id: table.id,
          tableNumber: table.table_number,
          menuUrl: menuUrl.toString(),
          qrImage: await QRCode.toDataURL(menuUrl.toString(), { width: 240, margin: 1 }),
        }
      }),
    )

    response.json({ tables })
  }),
)

router.get(
  '/payments',
  allowRoles('cashier'),
  asyncRoute(async (request, response) => {
    const parsed = z
      .object({ status: z.enum(['paid', 'unpaid', 'refunded', 'all']).optional() })
      .safeParse(request.query)
    if (!parsed.success) {
      throw new HttpError(400, 'Payment filter is not valid.')
    }

    const paymentStatus = parsed.data.status === 'all' ? undefined : parsed.data.status
    const orders = await getOrders({
      restaurantId: request.staff.restaurantId,
      paymentStatus,
      limit: 100,
    })
    response.json({ orders })
  }),
)

router.post(
  '/orders/:id/payment',
  allowRoles('cashier'),
  validate(paymentSchema),
  asyncRoute(async (request, response) => {
    const parsedId = uuidSchema.safeParse(request.params.id)
    if (!parsedId.success) {
      throw new HttpError(400, 'Order ID is not valid.')
    }

    const client = await pool.connect()
    let payment
    let order
    try {
      await client.query('BEGIN')
      order = await findOrder(client, request.staff.restaurantId, parsedId.data, true)
      if (!order || order.status === 'cancelled') {
        throw new HttpError(404, 'A payable order was not found.')
      }
      if (order.payment_status === 'paid') {
        throw new HttpError(409, 'This order has already been paid.')
      }

      const inserted = await client.query(
        `INSERT INTO payments (order_id, amount, method, status, recorded_by)
         VALUES ($1, $2, $3, 'paid', $4)
         RETURNING id, amount, method, status, recorded_at`,
        [order.id, order.total, request.validated.method, request.staff.id],
      )
      await client.query(
        `UPDATE orders
         SET payment_status = 'paid', payment_method = $1, updated_at = NOW()
         WHERE id = $2`,
        [request.validated.method, order.id],
      )
      await client.query(
        `INSERT INTO order_events (order_id, staff_user_id, event_type, details)
         VALUES ($1, $2, 'payment_recorded', $3::JSONB)`,
        [
          order.id,
          request.staff.id,
          JSON.stringify({ method: request.validated.method }),
        ],
      )
      payment = inserted.rows[0]
      order = { ...order, payment_status: 'paid', payment_method: request.validated.method }
      await client.query('COMMIT')
    } catch (error) {
      await rollbackTransaction(client, error)
    } finally {
      client.release()
    }

    const responseOrder = orderResponse(order)
    const io = request.app.get('io')
    io.to(`restaurant:${request.staff.restaurantId}`).emit('payment:updated', responseOrder)
    io.to(`order:${order.id}`).emit('order:updated', responseOrder)
    response.status(201).json({
      payment: {
        id: payment.id,
        amount: Number(payment.amount),
        method: payment.method,
        status: payment.status,
        recordedAt: payment.recorded_at,
      },
      order: responseOrder,
    })
  }),
)

export default router
