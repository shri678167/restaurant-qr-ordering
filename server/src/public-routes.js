import { createHash, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { pool } from './db.js'
import {
  asyncRoute,
  HttpError,
  rollbackTransaction,
  validate,
  uuidSchema,
} from './http.js'

const router = Router()
const restaurantSlug = process.env.DEFAULT_RESTAURANT_SLUG || 'saffron-and-sage'

const orderSchema = z
  .object({
    customerName: z.string().trim().min(1).max(80),
    customerPhone: z
      .string()
      .trim()
      .regex(/^[0-9+ ()-]{8,24}$/)
      .refine((phone) => {
        const digits = phone.replace(/\D/g, '')
        return digits.length >= 8 && digits.length <= 15
      }),
    orderType: z.enum(['dine_in', 'parcel']),
    tableToken: z.string().uuid().optional(),
    idempotencyKey: z.string().uuid(),
    trackingToken: z.string().uuid(),
    items: z
      .array(
        z
          .object({
            menuItemId: z.string().uuid(),
            quantity: z.number().int().min(1).max(20),
          })
          .strict(),
      )
      .min(1)
      .max(40)
      .refine((items) => new Set(items.map((item) => item.menuItemId)).size === items.length),
  })
  .strict()

const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const trackingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const reservationAvailabilityLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const reservationCreationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const reservationSessions = [
  { name: 'Morning', start: '08:00', end: '11:00' },
  { name: 'Lunch', start: '12:00', end: '15:00' },
  { name: 'Dinner', start: '18:00', end: '22:00' },
]
const reservationDurationMinutes = 90
const reservationIntervalMinutes = 30
const reservationTableCapacity = 4

const reservationAvailabilitySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  partySize: z.coerce.number().int().min(1).max(12),
}).strict()

const reservationSchema = z
  .object({
    customerName: z.string().trim().min(1).max(80),
    customerPhone: z
      .string()
      .trim()
      .regex(/^[0-9+ ()-]{8,24}$/)
      .refine((phone) => {
        const digits = phone.replace(/\D/g, '')
        return digits.length >= 8 && digits.length <= 15
      }),
    customerEmail: z.string().trim().email().max(254),
    partySize: z.number().int().min(1).max(12),
    reservationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    idempotencyKey: z.string().uuid(),
  })
  .strict()

function hashTrackingToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

function tokenMatches(storedHash, token) {
  const suppliedHash = Buffer.from(hashTrackingToken(token), 'hex')
  const savedHash = Buffer.from(storedHash, 'hex')
  return savedHash.length === suppliedHash.length && timingSafeEqual(savedHash, suppliedHash)
}

function toMinorUnits(value) {
  const [whole, fraction = ''] = String(value).split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2))
}

function formatOrder(order) {
  return {
    id: order.id,
    orderNumber: String(order.order_number),
    status: order.status,
    paymentStatus: order.payment_status,
    orderType: order.order_type,
    tableNumber: order.table_number,
    customerName: order.customer_name,
    total: Number(order.total),
    createdAt: order.created_at,
  }
}

function restaurantClock() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date())
  const part = (type) => parts.find((entry) => entry.type === type)?.value
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  }
}

function timeToMinutes(time) {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

function minutesToTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

function isValidReservationDate(date) {
  const timestamp = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date
}

function normalizeReservationDate(date) {
  return date instanceof Date ? date.toISOString().slice(0, 10) : String(date).slice(0, 10)
}

function getReservationSlots(date) {
  const clock = restaurantClock()
  if (date < clock.date) {
    throw new HttpError(400, 'Choose today or a future date for your reservation.')
  }

  const currentMinutes = date === clock.date ? clock.minutes : -1
  return reservationSessions.map((session) => {
    const slots = []
    const windowStart = timeToMinutes(session.start)
    const windowEnd = timeToMinutes(session.end)
    for (
      let start = windowStart;
      start + reservationDurationMinutes <= windowEnd;
      start += reservationIntervalMinutes
    ) {
      if (start <= currentMinutes) continue
      slots.push({
        startTime: minutesToTime(start),
        endTime: minutesToTime(start + reservationDurationMinutes),
      })
    }
    return { name: session.name, slots }
  })
}

function formatReservation(reservation, tableNumbers) {
  return {
    id: reservation.id,
    confirmationCode: reservation.id.slice(0, 8).toUpperCase(),
    customerName: reservation.customer_name,
    partySize: reservation.party_size,
    reservationDate: normalizeReservationDate(reservation.reservation_date),
    startTime: String(reservation.start_time).slice(0, 5),
    endTime: String(reservation.end_time).slice(0, 5),
    status: reservation.status,
    tableNumbers,
  }
}

async function getReservationTableNumbers(client, reservationId) {
  const result = await client.query(
    `SELECT restaurant_tables.table_number
     FROM reservation_tables
     JOIN restaurant_tables
       ON restaurant_tables.id = reservation_tables.table_id
       AND restaurant_tables.restaurant_id = reservation_tables.restaurant_id
     WHERE reservation_tables.reservation_id = $1
     ORDER BY restaurant_tables.table_number`,
    [reservationId],
  )
  return result.rows.map((row) => row.table_number)
}

router.get(
  '/menu',
  asyncRoute(async (request, response) => {
    const requestedSlug = request.query.restaurant || restaurantSlug
    const slugResult = z.string().regex(/^[a-z0-9-]{1,80}$/).safeParse(requestedSlug)
    if (!slugResult.success) {
      throw new HttpError(400, 'Restaurant name is not valid.')
    }

    const restaurantResult = await pool.query(
      `SELECT id, slug, name, phone, address, currency_code
       FROM restaurants
       WHERE slug = $1`,
      [slugResult.data],
    )
    const restaurant = restaurantResult.rows[0]
    if (!restaurant) {
      throw new HttpError(404, 'Restaurant was not found.')
    }

    const itemsResult = await pool.query(
      `SELECT
         item.id,
         category.name AS category,
         item.name,
         item.description,
         item.price,
         item.is_vegetarian,
         item.image_url,
         item.rating,
         item.badge
       FROM menu_items item
       JOIN menu_categories category
         ON category.id = item.category_id
         AND category.restaurant_id = item.restaurant_id
       WHERE item.restaurant_id = $1
         AND item.is_available = TRUE
       ORDER BY category.display_order, item.display_order, item.name`,
      [restaurant.id],
    )

    let table = null
    if (request.query.table !== undefined) {
      const tableToken = z.string().uuid().safeParse(request.query.table)
      if (!tableToken.success) {
        throw new HttpError(400, 'This table QR code is not valid.')
      }

      const tableResult = await pool.query(
        `SELECT table_number
         FROM restaurant_tables
         WHERE restaurant_id = $1 AND qr_token = $2 AND is_active = TRUE`,
        [restaurant.id, tableToken.data],
      )
      if (!tableResult.rows[0]) {
        throw new HttpError(404, 'This table QR code is not active.')
      }
      table = { tableNumber: tableResult.rows[0].table_number }
    }

    response.json({
      restaurant,
      table,
      items: itemsResult.rows.map((item) => ({
        id: item.id,
        category: item.category,
        name: item.name,
        description: item.description,
        price: Number(item.price),
        type: item.is_vegetarian ? 'Veg' : 'Non-veg',
        rating: String(item.rating),
        badge: item.badge || '',
        image: item.image_url,
      })),
    })
  }),
)

router.post(
  '/orders',
  orderLimiter,
  validate(orderSchema),
  asyncRoute(async (request, response) => {
    const input = request.validated
    const restaurantResult = await pool.query(
      'SELECT id FROM restaurants WHERE slug = $1',
      [restaurantSlug],
    )
    const restaurant = restaurantResult.rows[0]
    if (!restaurant) {
      throw new HttpError(503, 'The restaurant has not been set up yet.')
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${restaurant.id}:${input.idempotencyKey}`,
      ])

      const existingResult = await client.query(
        `SELECT
           orders.id,
           orders.order_number,
           orders.status,
           orders.payment_status,
           orders.order_type,
           orders.total,
           orders.created_at,
           orders.tracking_token_hash,
           restaurant_tables.table_number,
           customers.name AS customer_name
         FROM orders
         JOIN customers ON customers.id = orders.customer_id
         LEFT JOIN restaurant_tables ON restaurant_tables.id = orders.table_id
         WHERE orders.restaurant_id = $1 AND orders.idempotency_key = $2`,
        [restaurant.id, input.idempotencyKey],
      )
      if (existingResult.rows[0]) {
        const existing = existingResult.rows[0]
        if (!tokenMatches(existing.tracking_token_hash, input.trackingToken)) {
          throw new HttpError(409, 'This order request key has already been used.')
        }
        await client.query('COMMIT')
        return response.status(200).json({
          ...formatOrder(existing),
          trackingToken: input.trackingToken,
        })
      }

      let tableId = null
      let tableNumber = null
      if (input.orderType === 'dine_in') {
        if (!input.tableToken) {
          throw new HttpError(400, 'Scan your table QR code before placing a dine-in order.')
        }
        const tableResult = await client.query(
          `SELECT id, table_number
           FROM restaurant_tables
           WHERE restaurant_id = $1 AND qr_token = $2 AND is_active = TRUE
           FOR SHARE`,
          [restaurant.id, input.tableToken],
        )
        if (!tableResult.rows[0]) {
          throw new HttpError(400, 'This table QR code is not active.')
        }
        tableId = tableResult.rows[0].id
        tableNumber = tableResult.rows[0].table_number
      }

      const itemIds = input.items.map((item) => item.menuItemId)
      const menuResult = await client.query(
        `SELECT id, name, price
         FROM menu_items
         WHERE restaurant_id = $1
           AND is_available = TRUE
           AND id = ANY($2::UUID[])
         FOR SHARE`,
        [restaurant.id, itemIds],
      )
      if (menuResult.rows.length !== input.items.length) {
        throw new HttpError(409, 'One or more dishes are unavailable. Refresh the menu and try again.')
      }

      const menuById = new Map(menuResult.rows.map((item) => [item.id, item]))
      const orderLines = input.items.map((line) => {
        const menuItem = menuById.get(line.menuItemId)
        const unitPriceCents = toMinorUnits(menuItem.price)
        return {
          ...line,
          name: menuItem.name,
          unitPriceCents,
          lineTotalCents: unitPriceCents * line.quantity,
        }
      })
      const totalCents = orderLines.reduce((total, line) => total + line.lineTotalCents, 0)
      if (!Number.isSafeInteger(totalCents)) {
        throw new HttpError(400, 'The order total is too large.')
      }

      const customerResult = await client.query(
        `INSERT INTO customers (restaurant_id, name, phone)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id, phone)
         DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
         RETURNING id`,
        [restaurant.id, input.customerName, input.customerPhone],
      )

      const orderResult = await client.query(
        `INSERT INTO orders (
           restaurant_id,
           customer_id,
           table_id,
           order_type,
           total,
           idempotency_key,
           tracking_token_hash
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, order_number, status, payment_status, order_type, total, created_at`,
        [
          restaurant.id,
          customerResult.rows[0].id,
          tableId,
          input.orderType,
          (totalCents / 100).toFixed(2),
          input.idempotencyKey,
          hashTrackingToken(input.trackingToken),
        ],
      )
      const order = orderResult.rows[0]

      for (const line of orderLines) {
        await client.query(
          `INSERT INTO order_items (
             order_id, menu_item_id, name_snapshot, quantity, unit_price, line_total
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            order.id,
            line.menuItemId,
            line.name,
            line.quantity,
            (line.unitPriceCents / 100).toFixed(2),
            (line.lineTotalCents / 100).toFixed(2),
          ],
        )
      }
      await client.query(
        `INSERT INTO order_events (order_id, event_type, details)
         VALUES ($1, 'order_created', $2::JSONB)`,
        [order.id, JSON.stringify({ status: order.status, orderType: order.order_type })],
      )
      await client.query('COMMIT')

      const responseOrder = {
        ...formatOrder({
          ...order,
          customer_name: input.customerName,
          table_number: tableNumber,
        }),
        total: totalCents / 100,
        trackingToken: input.trackingToken,
      }
      const io = request.app.get('io')
      io.to(`restaurant:${restaurant.id}`).emit('order:created', responseOrder)
      io.to(`order:${order.id}`).emit('order:updated', responseOrder)
      return response.status(201).json(responseOrder)
    } catch (error) {
      await rollbackTransaction(client, error)
    } finally {
      client.release()
    }
  }),
)

router.get(
  '/orders/:id/status',
  trackingLimiter,
  asyncRoute(async (request, response) => {
    const parsedId = uuidSchema.safeParse(request.params.id)
    const authorization = request.get('authorization') || ''
    const parsedToken = z
      .string()
      .uuid()
      .safeParse(authorization.replace(/^Bearer\s+/i, ''))
    if (!parsedId.success || !parsedToken.success) {
      throw new HttpError(400, 'Order tracking details are not valid.')
    }

    const result = await pool.query(
      `SELECT
         orders.id,
         orders.order_number,
         orders.status,
         orders.order_type,
         orders.total,
         orders.updated_at,
         restaurant_tables.table_number,
         customers.name AS customer_name,
         orders.tracking_token_hash
       FROM orders
       JOIN customers ON customers.id = orders.customer_id
       LEFT JOIN restaurant_tables ON restaurant_tables.id = orders.table_id
       WHERE orders.id = $1`,
      [parsedId.data],
    )
    const order = result.rows[0]
    if (!order || !tokenMatches(order.tracking_token_hash, parsedToken.data)) {
      throw new HttpError(404, 'Order was not found.')
    }

    const itemsResult = await pool.query(
      `SELECT name_snapshot AS name, quantity, unit_price, line_total
       FROM order_items
       WHERE order_id = $1
       ORDER BY created_at`,
      [order.id],
    )

    response.json({
      order: formatOrder(order),
      items: itemsResult.rows.map(({ name, quantity, unit_price, line_total }) => ({
        name,
        quantity,
        unitPrice: Number(unit_price),
        lineTotal: Number(line_total),
      })),
    })
  }),
)

router.get(
  '/reservations/availability',
  reservationAvailabilityLimiter,
  asyncRoute(async (request, response) => {
    const parsed = reservationAvailabilitySchema.safeParse(request.query)
    if (!parsed.success || !isValidReservationDate(parsed.data?.date || '')) {
      throw new HttpError(400, 'Choose a valid reservation date and party size.')
    }
    const { date, partySize } = parsed.data
    const slots = getReservationSlots(date)
    const restaurantResult = await pool.query(
      'SELECT id FROM restaurants WHERE slug = $1',
      [restaurantSlug],
    )
    const restaurant = restaurantResult.rows[0]
    if (!restaurant) {
      throw new HttpError(503, 'The restaurant has not been set up yet.')
    }

    const [tablesResult, allocationsResult] = await Promise.all([
      pool.query(
        `SELECT id
         FROM restaurant_tables
         WHERE restaurant_id = $1 AND is_active = TRUE`,
        [restaurant.id],
      ),
      pool.query(
        `SELECT reservation_tables.table_id,
                to_char(reservations.start_time, 'HH24:MI') AS start_time,
                to_char(reservations.end_time, 'HH24:MI') AS end_time
         FROM reservations
         JOIN reservation_tables
           ON reservation_tables.reservation_id = reservations.id
           AND reservation_tables.restaurant_id = reservations.restaurant_id
         WHERE reservations.restaurant_id = $1
           AND reservations.reservation_date = $2
           AND reservations.status = 'confirmed'`,
        [restaurant.id, date],
      ),
    ])

    const requiredTables = Math.ceil(partySize / reservationTableCapacity)
    response.json({
      date,
      partySize,
      sessions: slots.map((session) => ({
        name: session.name,
        slots: session.slots.map((slot) => {
          const occupiedTables = new Set(
            allocationsResult.rows
              .filter(
                (allocation) =>
                  allocation.start_time < slot.endTime &&
                  allocation.end_time > slot.startTime,
              )
              .map((allocation) => allocation.table_id),
          )
          const availableTables = tablesResult.rows.filter(
            (table) => !occupiedTables.has(table.id),
          ).length
          return { ...slot, available: availableTables >= requiredTables }
        }),
      })),
    })
  }),
)

router.post(
  '/reservations',
  reservationCreationLimiter,
  validate(reservationSchema),
  asyncRoute(async (request, response) => {
    const input = request.validated
    if (!isValidReservationDate(input.reservationDate)) {
      throw new HttpError(400, 'Choose a valid reservation date.')
    }
    const sessions = getReservationSlots(input.reservationDate)
    const selectedSlot = sessions
      .flatMap((session) => session.slots)
      .find((slot) => slot.startTime === input.startTime)
    if (!selectedSlot) {
      throw new HttpError(400, 'Choose an available time during restaurant opening hours.')
    }

    const restaurantResult = await pool.query(
      'SELECT id FROM restaurants WHERE slug = $1',
      [restaurantSlug],
    )
    const restaurant = restaurantResult.rows[0]
    if (!restaurant) {
      throw new HttpError(503, 'The restaurant has not been set up yet.')
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`${restaurant.id}:${input.reservationDate}`],
      )

      const existingResult = await client.query(
        `SELECT id, customer_name, customer_phone, customer_email, party_size,
                reservation_date::TEXT AS reservation_date,
                start_time, end_time, status
         FROM reservations
         WHERE restaurant_id = $1 AND idempotency_key = $2`,
        [restaurant.id, input.idempotencyKey],
      )
      if (existingResult.rows[0]) {
        const existing = existingResult.rows[0]
        if (
          existing.customer_name !== input.customerName ||
          existing.customer_phone !== input.customerPhone ||
          existing.customer_email !== input.customerEmail ||
          existing.party_size !== input.partySize ||
          normalizeReservationDate(existing.reservation_date) !== input.reservationDate ||
          String(existing.start_time).slice(0, 5) !== input.startTime
        ) {
          throw new HttpError(409, 'This reservation request key has already been used.')
        }
        const tableNumbers = await getReservationTableNumbers(client, existing.id)
        await client.query('COMMIT')
        return response.status(200).json(formatReservation(existing, tableNumbers))
      }

      const tablesResult = await client.query(
        `SELECT id, table_number
         FROM restaurant_tables
         WHERE restaurant_id = $1 AND is_active = TRUE
         ORDER BY table_number
         FOR UPDATE`,
        [restaurant.id],
      )
      const allocationsResult = await client.query(
        `SELECT reservation_tables.table_id
         FROM reservations
         JOIN reservation_tables
           ON reservation_tables.reservation_id = reservations.id
           AND reservation_tables.restaurant_id = reservations.restaurant_id
         WHERE reservations.restaurant_id = $1
           AND reservations.reservation_date = $2
           AND reservations.status = 'confirmed'
           AND reservations.start_time < $3::TIME
           AND reservations.end_time > $4::TIME`,
        [
          restaurant.id,
          input.reservationDate,
          selectedSlot.endTime,
          selectedSlot.startTime,
        ],
      )
      const occupiedTables = new Set(
        allocationsResult.rows.map((allocation) => allocation.table_id),
      )
      const availableTables = tablesResult.rows.filter(
        (table) => !occupiedTables.has(table.id),
      )
      const requiredTables = Math.ceil(input.partySize / reservationTableCapacity)
      if (availableTables.length < requiredTables) {
        throw new HttpError(409, 'That time just filled up. Please choose another time.')
      }

      const assignedTables = availableTables.slice(0, requiredTables)
      const reservationResult = await client.query(
        `INSERT INTO reservations (
           restaurant_id, customer_name, customer_phone, customer_email,
           party_size, reservation_date, start_time, end_time, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::TIME, $8::TIME, $9)
         RETURNING id, customer_name, party_size,
                   reservation_date::TEXT AS reservation_date,
                   start_time, end_time, status`,
        [
          restaurant.id,
          input.customerName,
          input.customerPhone,
          input.customerEmail,
          input.partySize,
          input.reservationDate,
          selectedSlot.startTime,
          selectedSlot.endTime,
          input.idempotencyKey,
        ],
      )
      const reservation = reservationResult.rows[0]
      await client.query(
        `INSERT INTO reservation_tables (restaurant_id, reservation_id, table_id)
         SELECT $1, $2, UNNEST($3::UUID[])`,
        [restaurant.id, reservation.id, assignedTables.map((table) => table.id)],
      )
      await client.query('COMMIT')
      return response.status(201).json(
        formatReservation(
          reservation,
          assignedTables.map((table) => table.table_number),
        ),
      )
    } catch (error) {
      await rollbackTransaction(client, error)
    } finally {
      client.release()
    }
  }),
)

export default router
