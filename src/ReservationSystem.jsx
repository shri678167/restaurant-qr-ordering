import { useEffect, useRef, useState } from 'react'
import { apiRequest } from './api.js'
import './ReservationSystem.css'

function localDateValue(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function formatTime(time) {
  const [hours, minutes] = time.split(':').map(Number)
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
}

function formatDate(date) {
  return new Date(`${date}T00:00:00`).toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

function ReservationSystem() {
  const [isOpen, setIsOpen] = useState(false)
  const [partySize, setPartySize] = useState(2)
  const [reservationDate, setReservationDate] = useState(localDateValue)
  const [sessions, setSessions] = useState([])
  const [selectedTime, setSelectedTime] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [availabilityLoading, setAvailabilityLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [booking, setBooking] = useState(null)
  const idempotencyKey = useRef(null)

  useEffect(() => {
    if (!isOpen || booking) return undefined

    let mounted = true
    const params = new URLSearchParams({
      date: reservationDate,
      partySize: String(partySize),
    })

    apiRequest(`/api/reservations/availability?${params.toString()}`)
      .then((result) => {
        if (!mounted) return
        setSessions(result.sessions)
        setSelectedTime((current) => {
          const stillAvailable = result.sessions.some((session) =>
            session.slots.some(
              (slot) => slot.startTime === current && slot.available,
            ),
          )
          if (stillAvailable) return current
          return (
            result.sessions
              .flatMap((session) => session.slots)
              .find((slot) => slot.available)?.startTime || ''
          )
        })
      })
      .catch((requestError) => {
        if (mounted) {
          setSessions([])
          setSelectedTime('')
          setError(requestError.message)
        }
      })
      .finally(() => {
        if (mounted) setAvailabilityLoading(false)
      })

    return () => {
      mounted = false
    }
  }, [booking, isOpen, partySize, reservationDate])

  useEffect(() => {
    if (!isOpen) return undefined

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function handleKeyDown(event) {
      if (event.key === 'Escape') setIsOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  function updateField(setter, value) {
    idempotencyKey.current = null
    setter(value)
  }

  async function submitReservation(event) {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      if (!idempotencyKey.current) {
        if (!window.crypto?.randomUUID) {
          throw new Error('Secure reservations are not supported by this browser.')
        }
        idempotencyKey.current = window.crypto.randomUUID()
      }

      const result = await apiRequest('/api/reservations', {
        method: 'POST',
        body: JSON.stringify({
          customerName,
          customerPhone,
          customerEmail,
          partySize,
          reservationDate,
          startTime: selectedTime,
          idempotencyKey: idempotencyKey.current,
        }),
      })
      setBooking(result)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSubmitting(false)
    }
  }

  function closeDialog() {
    setIsOpen(false)
    setBooking(null)
    setError('')
  }

  return (
    <>
      <button
        className="topbar-cta reservation-trigger"
        type="button"
        onClick={() => {
          setBooking(null)
          setError('')
          setAvailabilityLoading(true)
          setIsOpen(true)
        }}
        aria-label="Reserve a table"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="16" rx="2" />
          <path d="M7.5 3v4M16.5 3v4M3.5 9.5h17M8 13h3m2 0h3m-8 4h3" />
        </svg>
        Reserve
      </button>

      {isOpen && (
        <div className="overlay overlay--center" role="presentation">
          <button
            className="overlay-backdrop"
            type="button"
            aria-label="Close reservation"
            onClick={closeDialog}
          />
          <section
            className="reservation-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reservation-title"
          >
            <div className="drawer-heading reservation-heading">
              <div>
                <span className="drawer-eyebrow">SAVE YOUR SEAT</span>
                <h2 id="reservation-title">
                  {booking ? 'Your table is reserved.' : 'Reserve a table'}
                </h2>
                <p>
                  {booking
                    ? 'Your reservation is confirmed.'
                    : 'Choose your party size, date, and a time that suits you.'}
                </p>
              </div>
              <button
                className="close-button"
                type="button"
                onClick={closeDialog}
                aria-label="Close reservation"
                autoFocus
              >
                ×
              </button>
            </div>

            {booking ? (
              <div className="reservation-confirmation" role="status">
                <span className="preview-sparkle" aria-hidden="true">✳</span>
                <span className="drawer-eyebrow">BOOKING CONFIRMED</span>
                <strong className="reservation-code">
                  #{booking.confirmationCode}
                </strong>
                <div className="reservation-confirmation-details">
                  <span>{formatDate(booking.reservationDate)}</span>
                  <span>
                    {formatTime(booking.startTime)}–{formatTime(booking.endTime)}
                  </span>
                  <span>
                    {booking.partySize} {booking.partySize === 1 ? 'guest' : 'guests'}
                  </span>
                  {booking.tableNumbers.length > 0 && (
                    <span>Table {booking.tableNumbers.join(', ')}</span>
                  )}
                </div>
                <p>
                  We’ve saved your table. Keep your confirmation code for your visit.
                </p>
                <button className="primary-action" type="button" onClick={closeDialog}>
                  Done
                </button>
              </div>
            ) : (
              <form className="reservation-form" onSubmit={submitReservation}>
                <div className="reservation-party-row">
                  <div>
                    <strong>Number of guests</strong>
                    <small>Up to 12 guests</small>
                  </div>
                  <div
                    className="quantity-control"
                    role="group"
                    aria-label={`Number of guests, ${partySize}`}
                  >
                    <button
                      type="button"
                      disabled={partySize <= 1}
                      aria-label="Remove one guest"
                      onClick={() => {
                        updateField(setPartySize, Math.max(1, partySize - 1))
                        setAvailabilityLoading(true)
                        setError('')
                        setSelectedTime('')
                      }}
                    >
                      −
                    </button>
                    <span aria-live="polite">{partySize}</span>
                    <button
                      type="button"
                      disabled={partySize >= 12}
                      aria-label="Add one guest"
                      onClick={() => {
                        updateField(setPartySize, Math.min(12, partySize + 1))
                        setAvailabilityLoading(true)
                        setError('')
                        setSelectedTime('')
                      }}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="form-field">
                  <label htmlFor="reservation-date">Date</label>
                  <input
                    id="reservation-date"
                    type="date"
                    min={localDateValue()}
                    required
                    value={reservationDate}
                    onChange={(event) => {
                      updateField(setReservationDate, event.target.value)
                      setAvailabilityLoading(true)
                      setError('')
                      setSelectedTime('')
                    }}
                  />
                </div>

                <fieldset className="reservation-time-fieldset">
                  <legend>Choose a time</legend>
                  {availabilityLoading ? (
                    <p className="reservation-slot-note" role="status">
                      Checking available tables…
                    </p>
                  ) : (
                    <div className="reservation-sessions">
                      {sessions.map((session) => (
                        <section className="reservation-session" key={session.name}>
                          <h3>{session.name}</h3>
                          {session.slots.length > 0 ? (
                            <div className="reservation-slot-list">
                              {session.slots.map((slot) => (
                                <button
                                  className={`reservation-slot${selectedTime === slot.startTime ? ' reservation-slot--selected' : ''}`}
                                  key={slot.startTime}
                                  type="button"
                                  disabled={!slot.available}
                                  aria-pressed={selectedTime === slot.startTime}
                                  onClick={() => {
                                    idempotencyKey.current = null
                                    setSelectedTime(slot.startTime)
                                  }}
                                >
                                  {formatTime(slot.startTime)}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <p className="reservation-slot-note">
                              No more start times today.
                            </p>
                          )}
                        </section>
                      ))}
                    </div>
                  )}
                </fieldset>

                <div className="form-field">
                  <label htmlFor="reservation-name">Your name</label>
                  <input
                    id="reservation-name"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    required
                    value={customerName}
                    onChange={(event) =>
                      updateField(setCustomerName, event.target.value)
                    }
                    placeholder="e.g. Alex Patel"
                  />
                </div>

                <div className="reservation-contact-grid">
                  <div className="form-field">
                    <label htmlFor="reservation-phone">Phone number</label>
                    <input
                      id="reservation-phone"
                      type="tel"
                      autoComplete="tel"
                      inputMode="tel"
                      maxLength={24}
                      title="Enter a phone number with 8–15 digits."
                      required
                      value={customerPhone}
                      onChange={(event) =>
                        updateField(setCustomerPhone, event.target.value)
                      }
                      placeholder="+91 98765 43210"
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="reservation-email">Email address</label>
                    <input
                      id="reservation-email"
                      type="email"
                      autoComplete="email"
                      maxLength={254}
                      required
                      value={customerEmail}
                      onChange={(event) =>
                        updateField(setCustomerEmail, event.target.value)
                      }
                      placeholder="you@example.com"
                    />
                  </div>
                </div>

                {error && <p className="checkout-error" role="alert">{error}</p>}
                <button
                  className="primary-action"
                  type="submit"
                  disabled={
                    submitting ||
                    availabilityLoading ||
                    !selectedTime ||
                    !sessions.some((session) =>
                      session.slots.some(
                        (slot) =>
                          slot.startTime === selectedTime && slot.available,
                      ),
                    )
                  }
                >
                  {submitting ? 'Reserving your table…' : 'Confirm reservation'}
                  {!submitting && <span aria-hidden="true">→</span>}
                </button>
                <p className="reservation-note">
                  Morning 8–11 · Lunch 12–3 · Dinner 6–10. Each booking holds
                  its table for 90 minutes.
                </p>
              </form>
            )}
          </section>
        </div>
      )}
    </>
  )
}

export default ReservationSystem
