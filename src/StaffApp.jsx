import { useCallback, useEffect, useState } from 'react'
import { io } from 'socket.io-client'
import { apiRequest, ApiError } from './api.js'
import './StaffApp.css'

const roleLabels = {
  chef: 'Chef',
  head_chef: 'Head chef',
  cashier: 'Cashier',
}

const rolePaths = {
  chef: '/staff/chef',
  head_chef: '/staff/head-chef',
  cashier: '/staff/cashier',
}

const statusLabels = {
  pending: 'New',
  accepted: 'Accepted',
  preparing: 'Preparing',
  ready: 'Ready',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

function StaffLogin({ onLogin, connectionError }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function submitLogin(event) {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      const result = await apiRequest('/api/staff/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      onLogin(result.staff)
      window.location.assign(rolePaths[result.staff.role])
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="staff-login-page">
      <section className="staff-login-card">
        <a className="staff-brand" href="/">
          <span aria-hidden="true">✳</span> Saffron & Sage
        </a>
        <div className="staff-login-eyebrow">STAFF PORTAL</div>
        <h1>Welcome back.</h1>
        <p>Sign in with the account created for your restaurant role.</p>
        {connectionError && (
          <p className="staff-error" role="alert">{connectionError}</p>
        )}
        <form onSubmit={submitLogin}>
          <label htmlFor="staff-email">Email address</label>
          <input
            id="staff-email"
            type="email"
            autoComplete="username"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@restaurant.com"
          />
          <label htmlFor="staff-password">Password</label>
          <input
            id="staff-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Your password"
          />
          {error && <p className="staff-error" role="alert">{error}</p>}
          <button className="staff-primary-button" type="submit" disabled={submitting}>
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <a className="back-to-menu" href="/">← Back to customer menu</a>
      </section>
    </main>
  )
}

function OrderCard({
  order,
  role,
  chefs,
  paymentMethod,
  onPaymentMethodChange,
  onStatusChange,
  onAssign,
  onPayment,
  busy,
}) {
  const nextStatus = {
    pending: 'accepted',
    accepted: 'preparing',
    preparing: 'ready',
  }[order.status]
  const nextStatusLabels = {
    accepted: 'Accept order',
    preparing: 'Start preparing',
    ready: 'Mark ready',
  }

  return (
    <article className="staff-order-card">
      <div className="staff-order-heading">
        <div>
          <span className="staff-order-number">ORDER #{order.orderNumber}</span>
          <span className={`staff-status staff-status--${order.status}`}>
            {statusLabels[order.status] || order.status}
          </span>
        </div>
        <time dateTime={order.createdAt}>
          {new Date(order.createdAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </time>
      </div>

      <div className="staff-order-meta">
        <strong>{order.orderType === 'dine_in' ? `Table ${order.tableNumber || '—'}` : 'Parcel'}</strong>
        <span>{order.customerName}</span>
        {role === 'cashier' && <a href={`tel:${order.customerPhone}`}>{order.customerPhone}</a>}
      </div>

      <ul className="staff-order-items">
        {order.items.map((item, index) => (
          <li key={`${item.name}-${index}`}>
            <span><strong>{item.quantity} ×</strong> {item.name}</span>
            <span>₹{Number(item.lineTotal).toFixed(2)}</span>
          </li>
        ))}
      </ul>

      <div className="staff-order-total">
        <span>Total</span>
        <strong>₹{Number(order.total).toFixed(2)}</strong>
      </div>

      {role === 'head_chef' && order.status !== 'completed' && order.status !== 'cancelled' && (
        <label className="staff-select-label">
          Assign chef
          <select
            value={order.assignedTo || ''}
            onChange={(event) => onAssign(order.id, event.target.value)}
            disabled={busy || chefs.length === 0}
          >
            <option value="">Unassigned</option>
            {chefs.map((chef) => (
              <option key={chef.id} value={chef.id}>{chef.email}</option>
            ))}
          </select>
        </label>
      )}

      {role === 'cashier' && (
        <div className="cashier-actions">
          {order.paymentStatus !== 'paid' ? (
            <>
              <label className="staff-select-label">
                Payment method
                <select
                  value={paymentMethod}
                  onChange={(event) => onPaymentMethodChange(order.id, event.target.value)}
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                </select>
              </label>
              <button
                className="staff-primary-button"
                type="button"
                disabled={busy || order.status === 'cancelled'}
                onClick={() => onPayment(order.id, paymentMethod)}
              >
                Record payment
              </button>
            </>
          ) : (
            <div className="payment-recorded">
              Paid by {order.paymentMethod?.toUpperCase() || '—'}
            </div>
          )}
          {order.status === 'ready' && order.paymentStatus === 'paid' && (
            <button
              className="staff-secondary-button"
              type="button"
              disabled={busy}
              onClick={() => onStatusChange(order.id, 'completed')}
            >
              Complete order
            </button>
          )}
        </div>
      )}

      {role !== 'cashier' && nextStatus && (
        <button
          className="staff-primary-button"
          type="button"
          disabled={busy}
          onClick={() => onStatusChange(order.id, nextStatus)}
        >
          {nextStatusLabels[nextStatus]}
        </button>
      )}
    </article>
  )
}

function StaffDashboard({ staff, onLogout, logoutError }) {
  const [orders, setOrders] = useState([])
  const [summary, setSummary] = useState(null)
  const [activity, setActivity] = useState([])
  const [chefs, setChefs] = useState([])
  const [tables, setTables] = useState([])
  const [paymentMethods, setPaymentMethods] = useState({})
  const [error, setError] = useState('')
  const [liveError, setLiveError] = useState('')
  const [busyOrder, setBusyOrder] = useState('')
  const [loading, setLoading] = useState(true)

  const loadDashboard = useCallback(async () => {
    const orderPath =
      staff.role === 'cashier'
        ? '/api/staff/payments?status=all'
        : '/api/staff/orders'
    const orderRequest = apiRequest(orderPath)

    if (staff.role === 'head_chef') {
      const [orderData, summaryData, chefData, tableData] = await Promise.all([
        orderRequest,
        apiRequest('/api/staff/kitchen-summary'),
        apiRequest('/api/staff/chefs'),
        apiRequest('/api/staff/tables'),
      ])
      setOrders(orderData.orders)
      setSummary(summaryData.summary)
      setActivity(summaryData.activity)
      setChefs(chefData.chefs)
      setTables(tableData.tables)
      return
    }

    const orderData = await orderRequest
    setOrders(orderData.orders)
  }, [staff.role])

  useEffect(() => {
    let stopped = false
    let socket

    async function connectDashboard() {
      try {
        await loadDashboard()
        if (stopped) return
        setError('')
        setLoading(false)

        const { token } = await apiRequest('/api/staff/socket-token')
        if (stopped) return
        socket = io({
          auth: { staffTicket: token },
          withCredentials: true,
        })
        const refresh = () => loadDashboard().catch((refreshError) => setError(refreshError.message))
        socket.on('order:created', refresh)
        socket.on('order:updated', refresh)
        socket.on('payment:updated', refresh)
        socket.on('connect', () => setLiveError(''))
        socket.on('connect_error', () =>
          setLiveError('Live updates are reconnecting. You can still refresh this page.'),
        )
      } catch (requestError) {
        if (requestError instanceof ApiError && requestError.status === 401) {
          onLogout()
          return
        }
        setError(requestError.message)
        setLoading(false)
      }
    }

    connectDashboard()
    return () => {
      stopped = true
      socket?.disconnect()
    }
  }, [loadDashboard, onLogout])

  async function updateOrder(path, body, orderId) {
    setBusyOrder(orderId)
    setError('')
    try {
      await apiRequest(path, { method: 'PATCH', body: JSON.stringify(body) })
      await loadDashboard()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyOrder('')
    }
  }

  async function recordPayment(orderId, method) {
    setBusyOrder(orderId)
    setError('')
    try {
      await apiRequest(`/api/staff/orders/${orderId}/payment`, {
        method: 'POST',
        body: JSON.stringify({ method }),
      })
      await loadDashboard()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyOrder('')
    }
  }

  const activeOrders = orders.filter(
    (order) => order.status !== 'completed' && order.status !== 'cancelled',
  )
  const paymentRows = orders.filter((order) => order.status !== 'cancelled')

  return (
    <main className="staff-page">
      <header className="staff-topbar">
        <a className="staff-brand" href="/">
          <span aria-hidden="true">✳</span> Saffron & Sage
        </a>
        <div className="staff-user">
          <span>{staff.email}</span>
          <strong>{roleLabels[staff.role]}</strong>
          <button type="button" onClick={onLogout}>Sign out</button>
        </div>
      </header>

      <section className="staff-content">
        <div className="staff-page-heading">
          <div>
            <div className="staff-login-eyebrow">RESTAURANT WORKSPACE</div>
            <h1>
              {staff.role === 'chef'
                ? 'Kitchen orders'
                : staff.role === 'head_chef'
                  ? 'Kitchen overview'
                  : 'Orders & payments'}
            </h1>
            <p>
              {staff.role === 'chef'
                ? 'Accept new orders and keep each dish moving.'
                : staff.role === 'head_chef'
                  ? 'Coordinate the kitchen, team, and table QR codes.'
                  : 'Review each bill and record the payment method.'}
            </p>
          </div>
          <span className="live-indicator"><span /> Live workspace</span>
        </div>

        {logoutError && (
          <div className="staff-error staff-error--banner" role="alert">
            {logoutError}
          </div>
        )}
        {liveError && <div className="staff-notice" role="status">{liveError}</div>}
        {error && (
          <div className="staff-error staff-error--banner" role="alert">
            {error}
            <button type="button" onClick={() => loadDashboard().catch((e) => setError(e.message))}>
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="staff-loading">Loading your restaurant workspace…</div>
        ) : (
          <>
            {staff.role === 'head_chef' && summary && (
              <div className="staff-metrics">
                {[
                  ['New', summary.pending],
                  ['Accepted', summary.accepted],
                  ['Preparing', summary.preparing],
                  ['Ready', summary.ready],
                  ['Completed today', summary.completed_today],
                  ['Average to ready', summary.average_minutes_to_ready ? `${summary.average_minutes_to_ready} min` : '—'],
                ].map(([label, value]) => (
                  <article className="staff-metric-card" key={label}>
                    <span>{label}</span>
                    <strong>{value ?? 0}</strong>
                  </article>
                ))}
              </div>
            )}

            <section className="staff-panel">
              <div className="staff-panel-heading">
                <div>
                  <h2>{staff.role === 'cashier' ? 'Payment register' : 'Current orders'}</h2>
                  <p>
                    {staff.role === 'cashier'
                      ? `${paymentRows.filter((order) => order.paymentStatus === 'unpaid').length} unpaid · ${paymentRows.filter((order) => order.paymentStatus === 'paid').length} paid`
                      : `${activeOrders.length} active ${activeOrders.length === 1 ? 'order' : 'orders'}`}
                  </p>
                </div>
                <button
                  className="staff-secondary-button"
                  type="button"
                  onClick={() => loadDashboard().catch((e) => setError(e.message))}
                >
                  Refresh
                </button>
              </div>

              {staff.role === 'cashier' ? (
                <div className="staff-order-grid">
                  {paymentRows.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      role={staff.role}
                      paymentMethod={paymentMethods[order.id] || 'cash'}
                      onPaymentMethodChange={(id, method) =>
                        setPaymentMethods((current) => ({ ...current, [id]: method }))
                      }
                      onPayment={recordPayment}
                      onStatusChange={(id, status) =>
                        updateOrder(`/api/staff/orders/${id}/status`, { status }, id)
                      }
                      busy={busyOrder === order.id}
                    />
                  ))}
                </div>
              ) : (
                <div className="staff-order-grid">
                  {activeOrders.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      role={staff.role}
                      chefs={chefs}
                      onStatusChange={(id, status) =>
                        updateOrder(`/api/staff/orders/${id}/status`, { status }, id)
                      }
                      onAssign={(id, staffId) =>
                        updateOrder(`/api/staff/orders/${id}/assignment`, { staffId }, id)
                      }
                      busy={busyOrder === order.id}
                    />
                  ))}
                </div>
              )}

              {((staff.role === 'cashier' && paymentRows.length === 0) ||
                (staff.role !== 'cashier' && activeOrders.length === 0)) && (
                <div className="staff-empty">
                  <span aria-hidden="true">✳</span>
                  <strong>No orders to show</strong>
                  <p>New customer orders will appear here automatically.</p>
                </div>
              )}
            </section>

            {staff.role === 'head_chef' && (
              <>
                <section className="staff-panel">
                  <div className="staff-panel-heading">
                    <div>
                      <h2>Kitchen activity</h2>
                      <p>Recent order updates from your team</p>
                    </div>
                  </div>
                  {activity.length > 0 ? (
                    <ul className="activity-list">
                      {activity.map((event) => (
                        <li key={event.id}>
                          <span className="activity-dot" />
                          <span>
                            <strong>{event.staff_email || 'Customer'}</strong>
                            {' '}{event.event_type.replaceAll('_', ' ')} order #{event.order_number}
                          </span>
                          <time dateTime={event.created_at}>
                            {new Date(event.created_at).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </time>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="staff-empty-inline">No kitchen activity has been recorded yet.</p>
                  )}
                </section>

                <section className="staff-panel">
                  <div className="staff-panel-heading">
                    <div>
                      <h2>Table QR codes</h2>
                      <p>Print or open the menu link assigned to each table.</p>
                    </div>
                  </div>
                  <div className="qr-grid">
                    {tables.map((table) => (
                      <article className="qr-card" key={table.id}>
                        <img src={table.qrImage} alt={`QR code for table ${table.tableNumber}`} />
                        <strong>Table {table.tableNumber}</strong>
                        <a href={table.menuUrl} target="_blank" rel="noreferrer">
                          Open table menu ↗
                        </a>
                      </article>
                    ))}
                  </div>
                </section>
              </>
            )}
          </>
        )}
      </section>
    </main>
  )
}

function StaffApp() {
  const [staff, setStaff] = useState(null)
  const [checkingSession, setCheckingSession] = useState(true)
  const [sessionError, setSessionError] = useState('')
  const [logoutError, setLogoutError] = useState('')

  useEffect(() => {
    let mounted = true
    apiRequest('/api/staff/me')
      .then(({ staff: currentStaff }) => {
        if (mounted) setStaff(currentStaff)
      })
      .catch((error) => {
        if (mounted && !(error instanceof ApiError && error.status === 401)) {
          setSessionError(error.message)
        }
      })
      .finally(() => {
        if (mounted) setCheckingSession(false)
      })
    return () => {
      mounted = false
    }
  }, [])

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/staff/logout', { method: 'POST' })
      setLogoutError('')
      setStaff(null)
      window.location.assign('/staff/login')
    } catch (error) {
      setLogoutError(error.message)
    }
  }, [])

  if (checkingSession) {
    return <main className="staff-login-page"><p className="staff-loading">Checking your session…</p></main>
  }

  if (!staff) {
    return (
      <StaffLogin
        connectionError={sessionError}
        onLogin={(currentStaff) => {
          setSessionError('')
          setStaff(currentStaff)
        }}
      />
    )
  }

  const expectedPath = rolePaths[staff.role]
  if (expectedPath && window.location.pathname !== expectedPath) {
    window.history.replaceState(null, '', expectedPath)
  }

  return (
    <StaffDashboard
      staff={staff}
      onLogout={logout}
      logoutError={logoutError}
    />
  )
}

export default StaffApp
