import { useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { apiRequest } from './api.js'
import ReservationSystem from './ReservationSystem.jsx'
import StaffApp from './StaffApp.jsx'
import './App.css'

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="10.8" cy="10.8" r="6.8" />
      <path d="m16 16 4.2 4.2" />
    </svg>
  )
}

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32">
        <path d="M24.8 6.5c-7.4.2-13.9 2.5-15.7 8.2-1.1 3.5.8 7.1 4.2 7.1 5.7 0 8.1-7.4 11.5-15.3Z" />
        <path d="M8.5 25.5c2.6-5.1 6.6-8.7 12-11" />
      </svg>
    </span>
  )
}

function QuantityControl({ quantity, onDecrease, onIncrease, label }) {
  return (
    <div
      className="quantity-control"
      role="group"
      aria-label={`${label}, quantity ${quantity}`}
    >
      <button
        type="button"
        onClick={onDecrease}
        aria-label={`Remove one ${label}`}
      >
        −
      </button>
      <span aria-live="polite">{quantity}</span>
      <button
        type="button"
        onClick={onIncrease}
        aria-label={`Add one ${label}`}
      >
        +
      </button>
    </div>
  )
}

function CustomerApp() {
  const [activeCategory, setActiveCategory] = useState('All dishes')
  const [searchTerm, setSearchTerm] = useState('')
  const [menuItems, setMenuItems] = useState([])
  const [menuLoading, setMenuLoading] = useState(true)
  const [menuError, setMenuError] = useState('')
  const [table, setTable] = useState(null)
  const [cart, setCart] = useState({})
  const [orderType, setOrderType] = useState('Parcel')
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [isCartOpen, setIsCartOpen] = useState(false)
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false)
  const [isOrderPreviewOpen, setIsOrderPreviewOpen] = useState(false)
  const [checkoutStep, setCheckoutStep] = useState('details')
  const [checkoutError, setCheckoutError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [activeOrder, setActiveOrder] = useState(null)
  const [trackingNotice, setTrackingNotice] = useState('')
  const checkoutAttempt = useRef(null)
  const tableToken = new URLSearchParams(window.location.search).get('table')

  useEffect(() => {
    let mounted = true
    const params = new URLSearchParams({ restaurant: 'saffron-and-sage' })
    if (tableToken) params.set('table', tableToken)

    async function loadMenu() {
      setMenuLoading(true)
      setMenuError('')
      try {
        const result = await apiRequest(`/api/menu?${params.toString()}`)
        if (!mounted) return
        setMenuItems(result.items)
        setTable(result.table)
        setOrderType(result.table ? 'Dine In' : 'Parcel')
      } catch (error) {
        if (mounted) setMenuError(error.message)
      } finally {
        if (mounted) setMenuLoading(false)
      }
    }

    loadMenu()
    return () => {
      mounted = false
    }
  }, [tableToken])

  const cartItems = useMemo(
    () =>
      menuItems
        .filter((item) => cart[item.id] > 0)
        .map((item) => ({ ...item, quantity: cart[item.id] })),
    [cart, menuItems],
  )
  const cartCount = cartItems.reduce((count, item) => count + item.quantity, 0)
  const subtotal = cartItems.reduce(
    (total, item) => total + item.price * item.quantity,
    0,
  )
  const categories = useMemo(
    () => ['All dishes', ...new Set(menuItems.map((item) => item.category))],
    [menuItems],
  )
  const activeOrderId = activeOrder?.id
  const activeTrackingToken = activeOrder?.trackingToken

  useEffect(() => {
    if (!isCartOpen && !isCheckoutOpen && !isOrderPreviewOpen) return undefined

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setIsCartOpen(false)
        setIsCheckoutOpen(false)
        setIsOrderPreviewOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isCartOpen, isCheckoutOpen, isOrderPreviewOpen])

  useEffect(() => {
    if (!activeOrderId || !activeTrackingToken) return undefined

    let mounted = true
    const id = activeOrderId
    const trackingToken = activeTrackingToken
    const refreshStatus = async () => {
      try {
        const result = await apiRequest(
          `/api/orders/${id}/status`,
          { headers: { Authorization: `Bearer ${trackingToken}` } },
        )
        if (mounted) setActiveOrder((current) => ({ ...current, ...result.order }))
      } catch (error) {
        if (mounted) setTrackingNotice(error.message)
      }
    }
    const socket = io({
      auth: { orderId: id, trackingToken },
      withCredentials: true,
    })
    socket.on('order:updated', (order) => {
      if (mounted && order.id === id) {
        setActiveOrder((current) => ({ ...current, ...order }))
        setTrackingNotice('')
      }
    })
    socket.on('connect_error', () => {
      if (mounted) setTrackingNotice('Live updates are reconnecting. We will check the order status again shortly.')
    })

    refreshStatus()
    const interval = window.setInterval(refreshStatus, 15_000)
    return () => {
      mounted = false
      window.clearInterval(interval)
      socket.disconnect()
    }
  }, [activeOrderId, activeTrackingToken])

  const filteredItems = useMemo(() => {
    const query = searchTerm.trim().toLowerCase()

    return menuItems.filter((item) => {
      const matchesCategory =
        activeCategory === 'All dishes' || item.category === activeCategory
      const matchesSearch =
        query.length === 0 ||
        `${item.name} ${item.description} ${item.category}`.toLowerCase().includes(query)

      return matchesCategory && matchesSearch
    })
  }, [activeCategory, menuItems, searchTerm])

  function browseMenu() {
    const menuSection = document.getElementById('menu')
    if (menuSection) menuSection.scrollIntoView({ behavior: 'smooth' })
  }

  function changeQuantity(itemId, amount) {
    setCart((currentCart) => {
      const nextQuantity = (currentCart[itemId] || 0) + amount
      const nextCart = { ...currentCart }

      if (nextQuantity <= 0) {
        delete nextCart[itemId]
      } else {
        nextCart[itemId] = nextQuantity
      }

      return nextCart
    })
  }

  function openCheckout() {
    setCheckoutStep('details')
    setCheckoutError('')
    checkoutAttempt.current = null
    setIsCartOpen(false)
    setIsCheckoutOpen(true)
  }

  function continueToReview(event) {
    event.preventDefault()
    setCheckoutStep('review')
  }

  async function placeOrder() {
    setCheckoutError('')
    setIsSubmitting(true)
    try {
      if (!checkoutAttempt.current) {
        if (!window.crypto?.randomUUID) {
          throw new Error('Secure order submission is not supported by this browser.')
        }
        checkoutAttempt.current = {
          idempotencyKey: window.crypto.randomUUID(),
          trackingToken: window.crypto.randomUUID(),
        }
      }

      const result = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          customerName,
          customerPhone,
          orderType: orderType === 'Dine In' ? 'dine_in' : 'parcel',
          tableToken: orderType === 'Dine In' ? tableToken : undefined,
          idempotencyKey: checkoutAttempt.current.idempotencyKey,
          trackingToken: checkoutAttempt.current.trackingToken,
          items: cartItems.map((item) => ({
            menuItemId: item.id,
            quantity: item.quantity,
          })),
        }),
      })

      setActiveOrder(result)
      setCart({})
      checkoutAttempt.current = null
      setIsCheckoutOpen(false)
      setIsOrderPreviewOpen(true)
    } catch (error) {
      setCheckoutError(error.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="site-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Saffron and Sage home">
          <BrandMark />
          <span className="brand-name">
            saffron <span>&</span> sage
          </span>
        </a>

        <nav className="topbar-links" aria-label="Main navigation">
          <a className="topbar-link topbar-link--active" href="#menu">
            The menu
          </a>
          <a className="topbar-link" href="#our-kitchen">
            Our kitchen
          </a>
        </nav>

        <ReservationSystem />
        <button
          className="topbar-cta order-trigger"
          type="button"
          onClick={() => setIsCartOpen(true)}
          aria-label={`Open your order, ${cartCount} ${cartCount === 1 ? 'item' : 'items'}`}
        >
          Your order <span className="order-count">{cartCount}</span>
        </button>
      </header>

      <main id="top">
        {activeOrder && !isOrderPreviewOpen && (
          <div className="tracking-banner" role="status">
            <span>ORDER #{activeOrder.orderNumber}</span>
            <strong>
              {activeOrder.status.replaceAll('_', ' ')}
            </strong>
            <button type="button" onClick={() => setIsOrderPreviewOpen(true)}>
              Track order
            </button>
          </div>
        )}
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <div className="eyebrow">
              <span className="eyebrow-dot" />
              GOOD FOOD, GROWN FROM TRADITION
            </div>
            <h1 id="hero-title">
              A little spice.
              <br />
              <span>A lot of soul.</span>
            </h1>
            <p className="hero-description">
              Gather around for honest Indian cooking, slow-made with love and
              served straight from our kitchen.
            </p>
            <button className="hero-button" type="button" onClick={browseMenu}>
              Find your favourite <span aria-hidden="true">↓</span>
            </button>
            <div className="hero-note">
              <span className="hero-note-stars" aria-label="Rated 4.9 out of 5">
                ★★★★★
              </span>
              <span>
                {table
                  ? `You're ordering from table ${table.tableNumber}`
                  : 'Scan a table QR code for dine-in ordering'}
              </span>
            </div>
          </div>

          <div className="hero-visual" id="our-kitchen">
            <img
              className="hero-image"
              src="https://images.unsplash.com/photo-1565557623262-b51c2513a641?auto=format&fit=crop&w=1400&q=90"
              alt="A colourful spread of freshly prepared Indian dishes"
            />
            <div className="hero-image-shade" />
            <div className="hero-sticker">
              <span className="sticker-sparkle" aria-hidden="true">
                ✳
              </span>
              <span>Made fresh</span>
              <strong>every day</strong>
            </div>
            <div className="hero-caption">
              <span>FROM OUR TABLE TO YOURS</span>
              <span className="caption-line" />
              <span>Est. with love</span>
            </div>
          </div>
          <span className="hero-flower hero-flower--one" aria-hidden="true">
            ✳
          </span>
          <span className="hero-flower hero-flower--two" aria-hidden="true">
            ✳
          </span>
        </section>

        <section className="menu-section" id="menu" aria-labelledby="menu-title">
          <div className="menu-heading">
            <div>
              <div className="eyebrow menu-eyebrow">
                <span className="eyebrow-dot" />
                MADE WITH HEART
              </div>
              <h2 id="menu-title">Something delicious awaits.</h2>
              <p className="menu-subtitle">
                A few of our most-loved things, made fresh for you.
              </p>
            </div>
            <label className="search-box">
              <SearchIcon />
              <span className="visually-hidden">Search dishes</span>
              <input
                type="search"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Find a dish..."
              />
              {searchTerm && (
                <button
                  className="search-clear"
                  type="button"
                  onClick={() => setSearchTerm('')}
                  aria-label="Clear search"
                >
                  ×
                </button>
              )}
            </label>
          </div>

          <div className="menu-toolbar">
            <div className="category-list" role="group" aria-label="Filter by category">
              {categories.map((category) => (
                <button
                  className={`category-chip${activeCategory === category ? ' category-chip--active' : ''}`}
                  key={category}
                  type="button"
                  aria-pressed={activeCategory === category}
                  onClick={() => setActiveCategory(category)}
                >
                  {category}
                </button>
              ))}
            </div>
            <p className="menu-count" aria-live="polite">
              {filteredItems.length} {filteredItems.length === 1 ? 'dish' : 'dishes'}
            </p>
          </div>

          {menuLoading ? (
            <div className="empty-state">
              <h3>Loading the menu…</h3>
              <p>Getting today’s dishes from the restaurant.</p>
            </div>
          ) : menuError ? (
            <div className="empty-state" role="alert">
              <span className="empty-state-icon" aria-hidden="true">!</span>
              <h3>Menu unavailable</h3>
              <p>{menuError}</p>
              <button
                className="reset-filters"
                type="button"
                onClick={() => window.location.reload()}
              >
                Try again
              </button>
            </div>
          ) : filteredItems.length > 0 ? (
            <div className="dish-grid">
              {filteredItems.map((item) => (
                <article className="dish-card" key={item.id}>
                  <div className="dish-image-wrap">
                    <img className="dish-image" src={item.image} alt={item.name} />
                    {item.badge && <span className="dish-badge">{item.badge}</span>}
                    <span
                      className={`diet-mark${item.type === 'Veg' ? ' diet-mark--veg' : ' diet-mark--nonveg'}`}
                      aria-label={item.type}
                      title={item.type}
                    >
                      <span />
                    </span>
                  </div>
                  <div className="dish-content">
                    <div className="dish-title-row">
                      <h3>{item.name}</h3>
                      <span className="dish-rating">
                        <span aria-hidden="true">★</span> {item.rating}
                      </span>
                    </div>
                    <p className="dish-description">{item.description}</p>
                    <div className="dish-meta">
                      <span>{item.category}</span>
                      <span className="meta-divider" />
                      <span>{item.type}</span>
                    </div>
                    <div className="dish-bottom">
                      <span className="dish-price">₹{item.price}</span>
                      <button
                        className="dish-add"
                        type="button"
                        onClick={() => changeQuantity(item.id, 1)}
                        aria-label={`Add one ${item.name} to your order`}
                      >
                        + Add
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <span className="empty-state-icon" aria-hidden="true">
                ✳
              </span>
              <h3>No dishes found</h3>
              <p>Try another search or choose a different category.</p>
              <button
                className="reset-filters"
                type="button"
                onClick={() => {
                  setActiveCategory('All dishes')
                  setSearchTerm('')
                }}
              >
                Show all dishes
              </button>
            </div>
          )}
        </section>
      </main>

      {cartCount > 0 && (
        <button
          className="mobile-cart-bar"
          type="button"
          onClick={() => setIsCartOpen(true)}
          aria-label={`View order with ${cartCount} ${cartCount === 1 ? 'item' : 'items'}, subtotal ₹${subtotal}`}
        >
          <span className="mobile-cart-count">{cartCount}</span>
          <span>
            View your order
            <small>
              {cartCount} {cartCount === 1 ? 'item' : 'items'}
            </small>
          </span>
          <strong>₹{subtotal} <span aria-hidden="true">→</span></strong>
        </button>
      )}

      {isCartOpen && (
        <div className="overlay" role="presentation">
          <button
            className="overlay-backdrop"
            type="button"
            aria-label="Close your order"
            onClick={() => setIsCartOpen(false)}
          />
          <aside
            className="cart-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cart-title"
          >
            <div className="drawer-heading">
              <div>
                <span className="drawer-eyebrow">YOUR TABLE, YOUR TASTE</span>
                <h2 id="cart-title">Your order</h2>
                <p>
                  {cartCount} {cartCount === 1 ? 'item' : 'items'} in your bag
                </p>
              </div>
              <button
                className="close-button"
                type="button"
                onClick={() => setIsCartOpen(false)}
                aria-label="Close your order"
                autoFocus
              >
                ×
              </button>
            </div>

            {cartItems.length > 0 ? (
              <>
                <div className="cart-items">
                  {cartItems.map((item) => (
                    <article className="cart-item" key={item.id}>
                      <img src={item.image} alt="" />
                      <div className="cart-item-info">
                        <h3>{item.name}</h3>
                        <span>{item.type}</span>
                        <strong>₹{item.price * item.quantity}</strong>
                      </div>
                      <QuantityControl
                        quantity={item.quantity}
                        label={item.name}
                        onDecrease={() => changeQuantity(item.id, -1)}
                        onIncrease={() => changeQuantity(item.id, 1)}
                      />
                    </article>
                  ))}
                </div>

                <div className="cart-summary">
                  <div className="summary-line">
                    <span>Subtotal</span>
                    <strong>₹{subtotal}</strong>
                  </div>
                  <div className="summary-line summary-total">
                    <span>Total</span>
                    <strong>₹{subtotal}</strong>
                  </div>
                  <p className="cart-summary-note">
                    Taxes and payment details will be confirmed when your order is connected to the restaurant.
                  </p>
                  <button
                    className="primary-action"
                    type="button"
                    onClick={openCheckout}
                  >
                    Continue to checkout <span aria-hidden="true">→</span>
                  </button>
                </div>
              </>
            ) : (
              <div className="cart-empty">
                <span aria-hidden="true">✳</span>
                <h3>Your bag is taking a little break.</h3>
                <p>Add something delicious from the menu to get started.</p>
                <button
                  className="primary-action"
                  type="button"
                  onClick={() => {
                    setIsCartOpen(false)
                    browseMenu()
                  }}
                >
                  Browse the menu
                </button>
              </div>
            )}
          </aside>
        </div>
      )}

      {isCheckoutOpen && (
        <div className="overlay" role="presentation">
          <button
            className="overlay-backdrop"
            type="button"
            aria-label="Close checkout"
            onClick={() => setIsCheckoutOpen(false)}
          />
          <section
            className="checkout-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="checkout-title"
          >
            <div className="drawer-heading">
              <div>
                <span className="drawer-eyebrow">
                  {checkoutStep === 'details' ? 'ALMOST THERE' : 'TAKE A LAST LOOK'}
                </span>
                <h2 id="checkout-title">
                  {checkoutStep === 'details' ? 'A few details.' : 'Your order summary.'}
                </h2>
                <p>
                  {checkoutStep === 'details'
                    ? 'Tell us how to get your meal ready.'
                    : 'Check everything before confirming your preview.'}
                </p>
              </div>
              <button
                className="close-button"
                type="button"
                onClick={() => setIsCheckoutOpen(false)}
                aria-label="Close checkout"
                autoFocus
              >
                ×
              </button>
            </div>

            {checkoutStep === 'details' ? (
              <form className="checkout-form" onSubmit={continueToReview}>
                <fieldset className="order-type-fieldset">
                  <legend>How would you like your order?</legend>
                  <div className="order-type-options">
                    {['Dine In', 'Parcel'].map((type) => (
                      <label
                        className={`order-type-option${orderType === type ? ' order-type-option--selected' : ''}`}
                        key={type}
                      >
                        <input
                          type="radio"
                          name="orderType"
                          value={type}
                          disabled={type === 'Dine In' && !table}
                          checked={orderType === type}
                          onChange={() => setOrderType(type)}
                        />
                        <span className="order-type-icon" aria-hidden="true">
                          {type === 'Dine In' ? '⌂' : '▣'}
                        </span>
                        <span>
                          <strong>{type}</strong>
                          <small>
                            {type === 'Dine In'
                              ? table
                                ? `Table ${table.tableNumber}`
                                : 'Scan a table QR first'
                              : 'Take it with you'}
                          </small>
                        </span>
                        <span className="radio-indicator" />
                      </label>
                    ))}
                  </div>
                  {orderType === 'Dine In' && (
                    <p className="field-note">
                      Table {table?.tableNumber} was identified from your QR code.
                    </p>
                  )}
                </fieldset>

                <div className="form-field">
                  <label htmlFor="customer-name">Your name</label>
                  <input
                    id="customer-name"
                    name="customerName"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    required
                    value={customerName}
                    onChange={(event) => setCustomerName(event.target.value)}
                    placeholder="e.g. Alex Patel"
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="customer-phone">Phone number</label>
                  <input
                    id="customer-phone"
                    name="customerPhone"
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    pattern="[0-9+ ]{8,20}"
                    title="Enter 8–20 digits, spaces, or a + sign."
                    required
                    value={customerPhone}
                    onChange={(event) => setCustomerPhone(event.target.value)}
                    placeholder="+91 98765 43210"
                  />
                </div>

                <div className="checkout-total">
                  <span>{cartCount} {cartCount === 1 ? 'item' : 'items'} · Total</span>
                  <strong>₹{subtotal}</strong>
                </div>
                <button className="primary-action" type="submit">
                  Review your order <span aria-hidden="true">→</span>
                </button>
                <p className="preview-disclaimer">
                  Your total is checked again using the restaurant’s current menu prices.
                </p>
              </form>
            ) : (
              <div className="review-content">
                <div className="review-customer">
                  <div>
                    <span>ORDER FOR</span>
                    <strong>{customerName}</strong>
                    <small>{customerPhone}</small>
                  </div>
                  <div>
                    <span>ORDER TYPE</span>
                    <strong>{orderType}</strong>
                    <small>
                      {orderType === 'Dine In'
                        ? `Table ${table?.tableNumber} from QR code`
                        : 'Takeaway order'}
                    </small>
                  </div>
                </div>
                <div className="review-items">
                  {cartItems.map((item) => (
                    <div className="review-item" key={item.id}>
                      <span>
                        <strong>{item.quantity} ×</strong> {item.name}
                      </span>
                      <strong>₹{item.price * item.quantity}</strong>
                    </div>
                  ))}
                </div>
                <div className="summary-line summary-total review-total">
                  <span>Total</span>
                  <strong>₹{subtotal}</strong>
                </div>
                <p className="preview-disclaimer">
                  The server checks dish availability and calculates the final total before saving your order.
                </p>
                {checkoutError && (
                  <p className="checkout-error" role="alert">{checkoutError}</p>
                )}
                <div className="review-actions">
                  <button
                    className="secondary-action"
                    type="button"
                    onClick={() => setCheckoutStep('details')}
                  >
                    ← Edit details
                  </button>
                  <button
                    className="primary-action"
                    type="button"
                    onClick={placeOrder}
                    disabled={isSubmitting}
                  >
                    {isSubmitting ? 'Placing order…' : 'Place order'}
                    {!isSubmitting && <span aria-hidden="true">→</span>}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {isOrderPreviewOpen && (
        <div className="overlay" role="presentation">
          <button
            className="overlay-backdrop"
            type="button"
            aria-label="Close order preview"
            onClick={() => setIsOrderPreviewOpen(false)}
          />
          <section
            className="preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="preview-title"
          >
            <span className="preview-sparkle" aria-hidden="true">✳</span>
            <span className="drawer-eyebrow">ORDER RECEIVED</span>
            <h2 id="preview-title">Thank you, {customerName}.</h2>
            <p className="placed-order-number">
              Order #{activeOrder?.orderNumber}
            </p>
            <div className="placed-order-status" aria-live="polite">
              <span className={`order-status order-status--${activeOrder?.status}`}>
                {activeOrder?.status?.replaceAll('_', ' ')}
              </span>
              <strong>₹{activeOrder?.total}</strong>
            </div>
            <p>
              Your order is saved. We’ll update its status as the restaurant prepares it.
            </p>
            {trackingNotice && <p className="checkout-error">{trackingNotice}</p>}
            <button
              className="primary-action"
              type="button"
              onClick={() => setIsOrderPreviewOpen(false)}
              autoFocus
            >
              Done
            </button>
          </section>
        </div>
      )}

      <footer className="site-footer">
        <a className="brand footer-brand" href="#top">
          <BrandMark />
          <span className="brand-name">
            saffron <span>&</span> sage
          </span>
        </a>
        <p>Gather well. Eat well. Leave a little happier.</p>
        <span className="footer-note">FRESH FROM OUR KITCHEN, WITH LOVE ✳</span>
      </footer>
    </div>
  )
}

function App() {
  return window.location.pathname.startsWith('/staff') ? (
    <StaffApp />
  ) : (
    <CustomerApp />
  )
}

export default App
