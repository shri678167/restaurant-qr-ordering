export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

export async function apiRequest(path, options = {}) {
  let response
  try {
    response = await fetch(path, {
      ...options,
      credentials: 'include',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    })
  } catch {
    throw new ApiError('Could not reach the restaurant server. Check that the API and database are running.', 0)
  }

  let payload = null
  if (response.status !== 204) {
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new ApiError(
        response.ok
          ? 'The server returned an unreadable response.'
          : 'The API server is unavailable. Start the backend and check its database connection.',
        response.status,
      )
    }
    try {
      payload = await response.json()
    } catch {
      throw new ApiError('The server returned invalid JSON.', response.status)
    }
  }

  if (!response.ok) {
    throw new ApiError(payload?.error || `Request failed with status ${response.status}.`, response.status)
  }

  return payload
}
