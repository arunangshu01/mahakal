import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  API_BASE,
  ApiError,
  clearMemories,
  deleteAccount,
  deleteMemory,
  getConversation,
  getHealth,
  getMemories,
  getSession,
  getSpotifyStatus,
  disconnectSpotify,
  isSignInRequired,
  resetConversation,
  sendMessage,
  sendRecording,
  signInWithGoogle,
  signOut,
  streamMessage,
  userTimezone,
} from './api'
import { STREAM_TOKEN, sseResponse, jsonResponse as json } from './test/responses'

const jsonResponse = (status, body) => json(body, status)

beforeEach(() => {
  globalThis.fetch = vi.fn()
})

describe('requests', () => {
  test('getHealth hits /health', async () => {
    fetch.mockResolvedValue(jsonResponse(200, { status: 'OK' }))
    await expect(getHealth()).resolves.toEqual({ status: 'OK' })
    expect(fetch).toHaveBeenCalledWith(`${API_BASE}/health`, undefined)
  })

  test('sendMessage posts JSON to /chat', async () => {
    fetch.mockResolvedValue(jsonResponse(200, { reply: 'Namaste', audio_b64: '' }))
    await expect(sendMessage('Hello')).resolves.toEqual({ reply: 'Namaste', audio_b64: '' })
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe(`${API_BASE}/chat`)
    expect(options.method).toBe('POST')
    expect(options.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(options.body)).toEqual({ text: 'Hello', timezone: userTimezone() })
  })

  test.each([
    ['audio/webm;codecs=opus', 'speech.webm'],
    ['audio/mp4', 'speech.mp4'],
    ['audio/ogg', 'speech.ogg'],
  ])('sendRecording uploads a %s blob as %s', async (type, filename) => {
    fetch.mockResolvedValue(jsonResponse(200, {}))
    await sendRecording(new Blob(['audio'], { type }))
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe(`${API_BASE}/listen`)
    expect(options.body).toBeInstanceOf(FormData)
    expect(options.body.get('file').name).toBe(filename)
    expect(options.body.get('timezone')).toBe(userTimezone())
  })

  test('resetConversation posts to /reset', async () => {
    fetch.mockResolvedValue(jsonResponse(200, { message: 'cleared' }))
    await resetConversation()
    expect(fetch).toHaveBeenCalledWith(`${API_BASE}/reset`, { method: 'POST' })
  })
})

describe('streaming', () => {
  test('gets a stream token, then streams events until done', async () => {
    fetch.mockResolvedValueOnce(jsonResponse(200, STREAM_TOKEN)).mockResolvedValueOnce(
      sseResponse([
        { type: 'tool', name: 'get_weather', label: 'Checking the weather' },
        { type: 'delta', text: 'Sunny ' },
        { type: 'delta', text: 'and 30°C.' },
        { type: 'done', reply: 'Sunny and 30°C.', audio_b64: 'AAA', guest_remaining: 3 },
      ]),
    )
    const events = []

    const done = await streamMessage('Weather?', (event) => events.push(event))

    expect(done).toMatchObject({ reply: 'Sunny and 30°C.', guest_remaining: 3 })
    expect(events.map((e) => e.type)).toEqual(['tool', 'delta', 'delta', 'done'])
    expect(fetch.mock.calls[0][0]).toBe(`${API_BASE}/chat/stream-token`)
    const [url, options] = fetch.mock.calls[1]
    expect(url).toBe(STREAM_TOKEN.stream_url)
    expect(options.headers.Authorization).toBe('Bearer stream-token')
    expect(JSON.parse(options.body)).toEqual({ text: 'Weather?', timezone: userTimezone() })
  })

  test('streams from Cloud Run when the backend says so', async () => {
    const remote = { ...STREAM_TOKEN, stream_url: 'https://mahakal-api.example.run.app/mahakal/api/v1/chat/stream' }
    fetch.mockResolvedValueOnce(jsonResponse(200, remote)).mockResolvedValueOnce(sseResponse([{ type: 'done', reply: 'ok' }]))
    await streamMessage('hi')
    expect(fetch.mock.calls[1][0]).toBe(remote.stream_url)
  })

  test('turns an error event into an ApiError', async () => {
    fetch.mockResolvedValueOnce(jsonResponse(200, STREAM_TOKEN)).mockResolvedValueOnce(
      sseResponse([{ type: 'error', error_message: 'Error: Providers down.', error_type: 'AllProvidersFailedError' }]),
    )
    await expect(streamMessage('hi')).rejects.toMatchObject({ message: 'Providers down.', type: 'AllProvidersFailedError' })
  })

  test('reports an HTTP error before streaming (e.g. guest limit)', async () => {
    fetch.mockResolvedValueOnce(jsonResponse(200, STREAM_TOKEN)).mockResolvedValueOnce(
      jsonResponse(401, { detail: { error_message: 'Error: Sign in.', error_type: 'GuestLimitReachedError' } }),
    )
    const error = await streamMessage('hi').catch((e) => e)
    expect(isSignInRequired(error)).toBe(true)
  })

  test('notices a stream that ends without a reply', async () => {
    fetch.mockResolvedValueOnce(jsonResponse(200, STREAM_TOKEN)).mockResolvedValueOnce(sseResponse([{ type: 'delta', text: 'Hal' }]))
    await expect(streamMessage('hi')).rejects.toThrow(/cut off/)
  })
})

describe('history, memories and account', () => {
  test.each([
    ['getConversation', () => getConversation(), '/conversation', undefined],
    ['getMemories', () => getMemories(), '/memories', undefined],
    ['deleteMemory', () => deleteMemory(2), '/memories/2', { method: 'DELETE' }],
    ['clearMemories', () => clearMemories(), '/memories', { method: 'DELETE' }],
    ['deleteAccount', () => deleteAccount(), '/auth/account', { method: 'DELETE' }],
    ['getSpotifyStatus', () => getSpotifyStatus(), '/spotify/status', undefined],
    ['disconnectSpotify', () => disconnectSpotify(), '/spotify', { method: 'DELETE' }],
  ])('%s calls %s', async (_, call, path, options) => {
    fetch.mockResolvedValue(jsonResponse(200, {}))
    await call()
    expect(fetch).toHaveBeenCalledWith(`${API_BASE}${path}`, options)
  })
})

describe('auth', () => {
  test('getSession reads /auth/me', async () => {
    fetch.mockResolvedValue(jsonResponse(200, { user: null, guest: { remaining: 5, limit: 5 } }))
    await expect(getSession()).resolves.toMatchObject({ guest: { remaining: 5 } })
    expect(fetch).toHaveBeenCalledWith(`${API_BASE}/auth/me`, undefined)
  })

  test('signInWithGoogle posts the Google credential', async () => {
    fetch.mockResolvedValue(jsonResponse(200, { user: { name: 'Shiva' } }))
    await signInWithGoogle('id-token')
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe(`${API_BASE}/auth/google`)
    expect(JSON.parse(options.body)).toEqual({ credential: 'id-token' })
  })

  test('signOut posts to /auth/logout', async () => {
    fetch.mockResolvedValue(jsonResponse(200, { user: null }))
    await signOut()
    expect(fetch).toHaveBeenCalledWith(`${API_BASE}/auth/logout`, { method: 'POST' })
  })

  test('guest limit errors are recognised', async () => {
    fetch.mockResolvedValue(
      jsonResponse(401, { detail: { error_message: 'Error: Sign in.', error_type: 'GuestLimitReachedError' } }),
    )
    const error = await sendMessage('hi').catch((e) => e)
    expect(error.type).toBe('GuestLimitReachedError')
    expect(isSignInRequired(error)).toBe(true)
    expect(isSignInRequired(new ApiError('x', 500, 'Other'))).toBe(false)
  })
})

describe('errors', () => {
  test('surfaces the backend error_message without the "Error:" prefix', async () => {
    fetch.mockResolvedValue(
      jsonResponse(503, { detail: { error_message: 'Error: Not configured.', error_type: 'NoProviderConfiguredError' } }),
    )
    await expect(sendMessage('hi')).rejects.toMatchObject({ message: 'Not configured.', status: 503 })
  })

  test('joins FastAPI validation messages', async () => {
    fetch.mockResolvedValue(jsonResponse(422, { detail: [{ msg: 'Field required' }, { msg: 'Too long' }] }))
    await expect(sendMessage('hi')).rejects.toThrow('Field required, Too long')
  })

  test('falls back to a generic message when the body is not JSON', async () => {
    fetch.mockResolvedValue({ ok: false, status: 504, json: () => Promise.reject(new Error('html')) })
    await expect(getHealth()).rejects.toMatchObject({ message: 'Request failed: 504', status: 504 })
  })

  test('explains when the backend cannot be reached', async () => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'))
    const error = await sendMessage('hi').catch((e) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(0)
    expect(error.message).toMatch(/backend running/i)
  })
})
