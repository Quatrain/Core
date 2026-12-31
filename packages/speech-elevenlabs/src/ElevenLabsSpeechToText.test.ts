import {
   BargeIn,
   createLatencyTracker,
   SpeechController,
   SpeechToTextError,
   withLatency,
   type SpeechEndReason,
   type SpeechSynthesizerInterface,
   type SpeechToTextErrorCode,
   type SpeechToTextEventsInterface,
} from '@quatrain/speech'
import {
   ElevenLabsSpeechToText,
   encodeBase64,
   type WebSocketFactory,
   type WebSocketLike,
} from './ElevenLabsSpeechToText'

/** Recorded fake WebSocket instance for unit tests. */
interface FakeSocketInterface extends WebSocketLike {
   url: string
   headers: Record<string, string>
   sent: string[]
   closeCalls: number
   bufferedAmount: number
}

/**
 * Builds a fake WebSocket factory capturing URLs, headers, sent frames and close calls.
 *
 * @param fireOnCloseSync - When `true`, `close()` invokes `onclose` synchronously.
 * @returns The factory and created sockets.
 */
function fakeWebSocketFactory(fireOnCloseSync = false): {
   factory: WebSocketFactory
   sockets: FakeSocketInterface[]
} {
   const sockets: FakeSocketInterface[] = []
   const factory: WebSocketFactory = (url, headers) => {
      const socket: FakeSocketInterface = {
         url,
         headers: { ...headers },
         sent: [],
         closeCalls: 0,
         bufferedAmount: 0,
         onopen: null,
         onmessage: null,
         onerror: null,
         onclose: null,
         send: (data: string) => {
            socket.sent.push(data)
         },
         close: () => {
            socket.closeCalls += 1
            if (fireOnCloseSync) {
               socket.onclose?.()
            }
         },
      }
      sockets.push(socket)
      return socket
   }
   return { factory, sockets }
}

/**
 * Encodes an ASCII string into a Uint8Array for RFC 4648 base64 test vectors.
 *
 * @param text - ASCII text.
 * @returns Byte array.
 */
function asciiBytes(text: string): Uint8Array {
   const bytes = new Uint8Array(text.length)
   for (let index = 0; index < text.length; index++) {
      bytes[index] = text.charCodeAt(index)
   }
   return bytes
}

const TEST_TEXT_ENCODER = new TextEncoder()

/**
 * Computes the UTF-8 byte length of an encoded audio frame for a given raw byte array.
 *
 * @param chunk - Raw PCM audio bytes.
 * @returns UTF-8 byte length of the serialized JSON frame.
 */
function encodedAudioFrameBytes(chunk: Uint8Array): number {
   return TEST_TEXT_ENCODER.encode(
      JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: encodeBase64(chunk) }),
   ).byteLength
}

/**
 * Computes the UTF-8 byte length of an encoded manual commit frame.
 *
 * @returns UTF-8 byte length of the serialized commit JSON frame.
 */
function encodedCommitFrameBytes(): number {
   return TEST_TEXT_ENCODER.encode(
      JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true }),
   ).byteLength
}

describe('encodeBase64', () => {
   it('matches RFC 4648 test vectors and arbitrary binary bytes', () => {
      expect(encodeBase64(asciiBytes(''))).toBe('')
      expect(encodeBase64(asciiBytes('f'))).toBe('Zg==')
      expect(encodeBase64(asciiBytes('fo'))).toBe('Zm8=')
      expect(encodeBase64(asciiBytes('foo'))).toBe('Zm9v')
      expect(encodeBase64(asciiBytes('foob'))).toBe('Zm9vYg==')
      expect(encodeBase64(asciiBytes('fooba'))).toBe('Zm9vYmE=')
      expect(encodeBase64(asciiBytes('foobar'))).toBe('Zm9vYmFy')
      expect(encodeBase64(new Uint8Array([0, 255, 128]))).toBe('AP+A')
   })
})

describe('ElevenLabsSpeechToText', () => {
   it('enforces exactly one of apiKey or token and never leaks credentials', () => {
      const { factory } = fakeWebSocketFactory()

      expect(() => new ElevenLabsSpeechToText({ webSocketFactory: factory })).toThrow(SpeechToTextError)
      try {
         new ElevenLabsSpeechToText({ webSocketFactory: factory })
      } catch (error) {
         expect(error).toBeInstanceOf(SpeechToTextError)
         expect((error as SpeechToTextError).code).toBe('auth')
      }

      const secretKey = 'sk_acme_secret_key_value'
      const secretToken = 'tok_acme_single_use'
      let bothError: unknown
      try {
         new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: secretKey, token: secretToken })
      } catch (error) {
         bothError = error
      }
      expect(bothError).toBeInstanceOf(SpeechToTextError)
      if (bothError instanceof SpeechToTextError) {
         expect(bothError.code).toBe('auth')
         expect(bothError.message).not.toContain(secretKey)
         expect(bothError.message).not.toContain(secretToken)
      }
   })

   it('sends apiKey exclusively in xi-api-key header and never in the URL', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const secretKey = 'sk_acme_server_only'
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: secretKey })
      expect(provider.id).toBe('elevenlabs')

      provider.open({ locale: 'fr-FR', sampleRate: 16000, endOfUtterance: 'manual' }, {})
      expect(sockets).toHaveLength(1)

      const socket = sockets[0]
      expect(socket.headers).toEqual({ 'xi-api-key': secretKey })
      expect(socket.url).not.toContain(secretKey)

      const parsed = new URL(socket.url)
      expect(parsed.origin).toBe('wss://api.elevenlabs.io')
      expect(parsed.pathname).toBe('/v1/speech-to-text/realtime')
      expect(parsed.searchParams.get('model_id')).toBe('scribe_v2_realtime')
      expect(parsed.searchParams.get('audio_format')).toBe('pcm_16000')
      expect(parsed.searchParams.get('commit_strategy')).toBe('manual')
      expect(parsed.searchParams.get('language_code')).toBe('fr')
      expect(parsed.searchParams.get('token')).toBeNull()
   })

   it('sends single-use token in the URL query and supports custom baseUrl, modelId and vad commit', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         token: 'tok_acme_123',
         baseUrl: 'wss://stt.example.org/',
         modelId: 'scribe_custom',
      })

      provider.open({ sampleRate: 24000, endOfUtterance: 'provider' }, {})
      const socket = sockets[0]
      expect(socket.headers).toEqual({})

      const parsed = new URL(socket.url)
      expect(parsed.origin).toBe('wss://stt.example.org')
      expect(parsed.pathname).toBe('/v1/speech-to-text/realtime')
      expect(parsed.searchParams.get('model_id')).toBe('scribe_custom')
      expect(parsed.searchParams.get('audio_format')).toBe('pcm_24000')
      expect(parsed.searchParams.get('commit_strategy')).toBe('vad')
      expect(parsed.searchParams.get('language_code')).toBeNull()
      expect(parsed.searchParams.get('token')).toBe('tok_acme_123')
   })

   it('enforces single-use token across open() calls while apiKey mode allows multiple sessions', () => {
      const tokenSentinel = 'tok_acme_single_use_SENTINEL'
      const { factory: tokenFactory, sockets: tokenSockets } = fakeWebSocketFactory()
      const tokenProvider = new ElevenLabsSpeechToText({
         webSocketFactory: tokenFactory,
         token: tokenSentinel,
      })

      tokenProvider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      expect(tokenSockets).toHaveLength(1)
      expect(tokenSockets[0].url).toContain(tokenSentinel)

      let secondOpenError: unknown
      try {
         tokenProvider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      } catch (error) {
         secondOpenError = error
      }
      expect(secondOpenError).toBeInstanceOf(SpeechToTextError)
      if (secondOpenError instanceof SpeechToTextError) {
         expect(secondOpenError.code).toBe('auth')
         expect(secondOpenError.message).toBe('ElevenLabs token already used')
         expect(secondOpenError.terminal).toBe(false)
         expect(secondOpenError.message).not.toContain(tokenSentinel)
      }
      expect(tokenSockets).toHaveLength(1)
      expect(tokenSockets.filter((socket) => socket.url.includes(tokenSentinel))).toHaveLength(1)

      const { factory: keyFactory, sockets: keySockets } = fakeWebSocketFactory()
      const keyProvider = new ElevenLabsSpeechToText({
         webSocketFactory: keyFactory,
         apiKey: 'sk_acme_multi_session',
      })
      keyProvider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      keyProvider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      expect(keySockets).toHaveLength(2)
   })

   it('queues audio and commit frames before open and flushes them in order on open', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]

      session.sendAudio(asciiBytes('foo'))
      session.sendAudio(asciiBytes('bar'))
      session.endUtterance()
      expect(socket.sent).toEqual([])

      socket.onopen?.()
      expect(socket.sent).toEqual([
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: 'Zm9v' }),
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: 'YmFy' }),
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true }),
      ])

      session.sendAudio(asciiBytes('f'))
      expect(socket.sent).toHaveLength(4)
      expect(socket.sent[3]).toBe(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: 'Zg==' }))
   })

   it('dispatches session_started, non-empty partial_transcript, committed_transcript and ignores unknown types', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const eventsLog: string[] = []

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'provider' },
         {
            onReady: () => eventsLog.push('ready'),
            onPartial: (text) => eventsLog.push(`partial:${text}`),
            onFinal: (text) => eventsLog.push(`final:${text}`),
         },
      )
      const socket = sockets[0]

      socket.onmessage?.({ data: JSON.stringify({ message_type: 'session_started', session_id: 's1' }) })
      // Empty partial keepalive must be filtered out.
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: '' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: 'Hello' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'Hello world.' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: '' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'future_event_type', payload: 1 }) })

      expect(eventsLog).toEqual(['ready', 'partial:Hello', 'final:Hello world.', 'final:'])
   })

   it('maps provider error types to normalized codes and terminal flags without leaking raw server text', () => {
      const cases: [string, SpeechToTextErrorCode, string, boolean][] = [
         ['auth_error', 'auth', 'ElevenLabs auth_error', true],
         ['unaccepted_terms', 'auth', 'ElevenLabs unaccepted_terms', true],
         ['quota_exceeded', 'quota', 'ElevenLabs quota_exceeded', true],
         ['rate_limited', 'rate_limited', 'ElevenLabs rate_limited', false],
         ['throttled', 'rate_limited', 'ElevenLabs throttled', false],
         ['resource_exhausted', 'rate_limited', 'ElevenLabs resource_exhausted', false],
         ['queue_overflow', 'rate_limited', 'ElevenLabs queue_overflow', false],
         ['commit_throttled', 'rate_limited', 'ElevenLabs commit_throttled', false],
         ['commit_throttled_burst', 'rate_limited', 'ElevenLabs commit_throttled', false],
         ['input_error', 'input', 'ElevenLabs input_error', false],
         ['chunk_size_exceeded', 'input', 'ElevenLabs chunk_size_exceeded', false],
         ['insufficient_audio_activity', 'input', 'ElevenLabs insufficient_audio_activity', false],
         ['session_time_limit_exceeded', 'provider', 'ElevenLabs session_time_limit_exceeded', true],
         ['error', 'provider', 'ElevenLabs error', false],
         ['transcriber_error', 'provider', 'ElevenLabs transcriber_error', false],
      ]

      const fakeSecret = 'sk_fake_secret_987654321'
      for (const [messageType, expectedCode, expectedMessage, expectedTerminal] of cases) {
         const { factory, sockets } = fakeWebSocketFactory()
         const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
         const errors: SpeechToTextError[] = []
         let closeCount = 0

         provider.open(
            { sampleRate: 16000, endOfUtterance: 'manual' },
            {
               onError: (error) => errors.push(error),
               onClose: () => {
                  closeCount += 1
               },
            },
         )
         const socket = sockets[0]
         socket.onmessage?.({
            data: JSON.stringify({
               message_type: messageType,
               error: `sensitive raw server details ${fakeSecret}`,
            }),
         })

         expect(errors).toHaveLength(1)
         expect(errors[0].code).toBe(expectedCode)
         expect(errors[0].message).toBe(expectedMessage)
         expect(errors[0].terminal).toBe(expectedTerminal)
         expect(errors[0].message).not.toContain('sensitive')
         expect(errors[0].message).not.toContain(fakeSecret)
         expect(closeCount).toBe(expectedTerminal ? 1 : 0)
         expect(socket.closeCalls).toBe(expectedTerminal ? 1 : 0)
      }
   })

   it('maps unknown error-like message_type to a fixed provider error without leaking sentinels', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const errors: SpeechToTextError[] = []

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         { onError: (error) => errors.push(error) },
      )
      const socket = sockets[0]

      socket.onmessage?.({
         data: JSON.stringify({
            message_type: 'error_sk_SENTINEL',
            error: 'sensitive server text SENTINEL',
         }),
      })

      expect(errors).toHaveLength(1)
      const err = errors[0]
      expect(err.code).toBe('provider')
      expect(err.message).toBe('ElevenLabs provider error')
      expect(err.terminal).toBe(false)
      expect(err.message).not.toContain('SENTINEL')
      for (const key of Object.getOwnPropertyNames(err)) {
         const value = (err as unknown as Record<string, unknown>)[key]
         expect(String(value)).not.toContain('SENTINEL')
      }
   })

   it('reports unknown message_type with string or object error field as provider without leaking server text', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const errors: SpeechToTextError[] = []

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         { onError: (error) => errors.push(error) },
      )
      const socket = sockets[0]
      const fakeSecret = 'sk_fake_secret_leak_check'

      socket.onmessage?.({
         data: JSON.stringify({
            message_type: 'unknown_string_failure',
            error: `internal details ${fakeSecret}`,
         }),
      })
      socket.onmessage?.({
         data: JSON.stringify({
            message_type: 'unknown_object_failure',
            error: { message: `nested details ${fakeSecret}`, code: 500 },
         }),
      })
      socket.onmessage?.({
         data: JSON.stringify({
            message_type: 'unknown_null_failure',
            error: null,
         }),
      })

      expect(errors).toHaveLength(2)
      expect(errors[0].code).toBe('provider')
      expect(errors[0].message).toBe('ElevenLabs provider error')
      expect(errors[0].message).not.toContain(fakeSecret)
      expect(errors[1].code).toBe('provider')
      expect(errors[1].message).toBe('ElevenLabs provider error')
      expect(errors[1].message).not.toContain(fakeSecret)
   })

   it('ignores known non-error message types', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const eventsLog: string[] = []

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'provider' },
         {
            onReady: () => eventsLog.push('ready'),
            onPartial: (text) => eventsLog.push(`partial:${text}`),
            onFinal: (text) => eventsLog.push(`final:${text}`),
            onError: (error) => eventsLog.push(`error:${error.code}:${error.message}`),
         },
      )
      const socket = sockets[0]

      const ignoredTypes = [
         'eager_end_of_turn',
         'turn_resumed',
         'committed_transcript_with_timestamps',
         'keyterms_updated',
         'scribe_warning',
      ]

      for (const messageType of ignoredTypes) {
         socket.onmessage?.({
            data: JSON.stringify({
               message_type: messageType,
               text: 'ignored',
            }),
         })
      }

      expect(eventsLog).toEqual([])
   })

   it('emits non-terminal provider error once for non-JSON frames and terminal transport error on socket onerror', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const errors: SpeechToTextError[] = []
      let closeCount = 0

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => errors.push(error),
            onClose: () => {
               closeCount += 1
            },
         },
      )
      const socket = sockets[0]

      socket.onmessage?.({ data: 'not json {' })
      socket.onmessage?.({ data: 'still not json {' })
      expect(closeCount).toBe(0)

      socket.onerror?.()
      socket.onclose?.()

      expect(errors.map((e) => e.code)).toEqual(['provider', 'transport'])
      expect(errors.map((e) => e.terminal)).toEqual([false, true])
      expect(closeCount).toBe(1)
   })

   it('makes close idempotent, emits onClose exactly once, and throws closed on sendAudio after close', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      let closeCount = 0

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onClose: () => {
               closeCount += 1
            },
         },
      )
      const socket = sockets[0]

      session.close()
      session.close()
      socket.onclose?.()

      expect(socket.closeCalls).toBe(1)
      expect(closeCount).toBe(1)

      let closedError: unknown
      try {
         session.sendAudio(asciiBytes('foo'))
      } catch (error) {
         closedError = error
      }
      expect(closedError).toBeInstanceOf(SpeechToTextError)
      if (closedError instanceof SpeechToTextError) {
         expect(closedError.code).toBe('closed')
      }
   })

   it('emits onClose exactly once when close triggers synchronous socket onclose', () => {
      const { factory, sockets } = fakeWebSocketFactory(true)
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      let closeCount = 0

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onClose: () => {
               closeCount += 1
            },
         },
      )

      session.close()
      expect(sockets[0].closeCalls).toBe(1)
      expect(closeCount).toBe(1)
   })

   it('normalizes webSocketFactory exceptions without leaking credentials and closes the session', async () => {
      const sentinel = 'sk_factory_SENTINEL_999'
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({
         apiKey: 'sk_acme',
         webSocketFactory: () => {
            throw new Error(`dial failed with ${sentinel}`)
         },
      })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}`)
            },
            onClose: () => {
               eventsLog.push('close')
            },
         },
      )

      let sendError: unknown
      try {
         session.sendAudio(asciiBytes('foo'))
      } catch (error) {
         sendError = error
      }
      expect(sendError).toBeInstanceOf(SpeechToTextError)
      if (sendError instanceof SpeechToTextError) {
         expect(sendError.code).toBe('closed')
      }

      await Promise.resolve()

      expect(eventsLog).toEqual(['error:transport', 'close'])
      expect(errors).toHaveLength(1)
      expect(errors[0].code).toBe('transport')
      expect(errors[0].message).toBe('ElevenLabs transport failure')
      expect(errors[0].terminal).toBe(true)
      expect('cause' in errors[0]).toBe(false)
      for (const key of Object.getOwnPropertyNames(errors[0])) {
         const value = (errors[0] as unknown as Record<string, unknown>)[key]
         expect(String(value)).not.toContain(sentinel)
      }

      // Idempotent close after factory failure does not emit onClose again.
      session.close()
      expect(eventsLog).toEqual(['error:transport', 'close'])
   })

   it('cancels pending factory failure error when close() is called immediately and emits onClose once', async () => {
      const eventsLog: string[] = []
      const provider = new ElevenLabsSpeechToText({
         apiKey: 'sk_acme',
         webSocketFactory: () => {
            throw new Error('dial failed')
         },
      })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => eventsLog.push(`error:${error.code}`),
            onClose: () => eventsLog.push('close'),
         },
      )

      session.close()
      session.close()
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(eventsLog).toEqual(['close'])
   })

   it('normalizes socket.send exceptions after open, closes transport, and never leaks credentials', () => {
      const sentinel = 'sk_send_SENTINEL_888'
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}`)
            },
            onClose: () => {
               eventsLog.push('close')
            },
         },
      )
      const socket = sockets[0]
      socket.onopen?.()
      socket.send = () => {
         throw new Error(`write failed ${sentinel}`)
      }

      expect(() => session.sendAudio(asciiBytes('foo'))).not.toThrow()
      expect(eventsLog).toEqual(['error:transport', 'close'])
      expect(socket.closeCalls).toBe(1)
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toBe('ElevenLabs transport failure')
      expect(errors[0].terminal).toBe(true)
      expect('cause' in errors[0]).toBe(false)
      for (const key of Object.getOwnPropertyNames(errors[0])) {
         const value = (errors[0] as unknown as Record<string, unknown>)[key]
         expect(String(value)).not.toContain(sentinel)
      }

      let closedError: unknown
      try {
         session.sendAudio(asciiBytes('bar'))
      } catch (error) {
         closedError = error
      }
      expect(closedError).toBeInstanceOf(SpeechToTextError)
      if (closedError instanceof SpeechToTextError) {
         expect(closedError.code).toBe('closed')
      }
   })

   it('normalizes socket.send exceptions during queue flushing on the 2nd queued frame', () => {
      const sentinel = 'sk_flush_SENTINEL_777'
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}`)
            },
            onClose: () => {
               eventsLog.push('close')
            },
         },
      )
      const socket = sockets[0]
      let attempts = 0
      socket.send = (data: string) => {
         attempts += 1
         if (attempts === 2) {
            throw new Error(`flush failed ${sentinel}`)
         }
         socket.sent.push(data)
      }

      session.sendAudio(asciiBytes('one'))
      session.sendAudio(asciiBytes('two'))
      session.sendAudio(asciiBytes('three'))

      expect(() => socket.onopen?.()).not.toThrow()
      expect(socket.sent).toHaveLength(1)
      expect(socket.closeCalls).toBe(1)
      expect(eventsLog).toEqual(['error:transport', 'close'])
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toBe('ElevenLabs transport failure')
      expect(errors[0].terminal).toBe(true)
      for (const key of Object.getOwnPropertyNames(errors[0])) {
         const value = (errors[0] as unknown as Record<string, unknown>)[key]
         expect(String(value)).not.toContain(sentinel)
      }

      expect(() => session.sendAudio(asciiBytes('four'))).toThrow(SpeechToTextError)
   })

   it('suppresses socket.close exceptions during user close() and emits only onClose', () => {
      const sentinel = 'sk_close_SENTINEL_666'
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}`)
            },
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]
      socket.close = () => {
         socket.closeCalls += 1
         throw new Error(`close failed ${sentinel}`)
      }

      expect(() => session.close()).not.toThrow()
      expect(socket.closeCalls).toBe(1)
      expect(eventsLog).toEqual(['close'])
      expect(errors).toHaveLength(0)

      let closedError: unknown
      try {
         session.sendAudio(asciiBytes('foo'))
      } catch (error) {
         closedError = error
      }
      expect(closedError).toBeInstanceOf(SpeechToTextError)
      if (closedError instanceof SpeechToTextError) {
         expect(closedError.code).toBe('closed')
      }
   })

   it('reports only one transport error when socket.send fails and cleanup socket.close also throws', () => {
      const sendSentinel = 'sk_send_SENTINEL_111'
      const closeSentinel = 'sk_close_SENTINEL_222'
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}`)
            },
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]
      socket.onopen?.()
      socket.send = () => {
         throw new Error(`write failed ${sendSentinel}`)
      }
      socket.close = () => {
         socket.closeCalls += 1
         throw new Error(`close failed ${closeSentinel}`)
      }

      expect(() => session.sendAudio(asciiBytes('foo'))).not.toThrow()
      expect(socket.closeCalls).toBe(1)
      expect(eventsLog).toEqual(['error:transport', 'close'])
      expect(errors).toHaveLength(1)
      expect(errors[0].code).toBe('transport')
      expect(errors[0].message).toBe('ElevenLabs transport failure')
      expect(errors[0].terminal).toBe(true)
      for (const key of Object.getOwnPropertyNames(errors[0])) {
         const value = (errors[0] as unknown as Record<string, unknown>)[key]
         expect(String(value)).not.toContain(sendSentinel)
         expect(String(value)).not.toContain(closeSentinel)
      }
   })

   it('reports terminal transport error when socket.close throws on provider-initiated close after a recoverable error', () => {
      const closeSentinel = 'sk_provider_close_SENTINEL_333'
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onFinal: (text) => eventsLog.push(`final:${text}`),
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}:${error.terminal}`)
            },
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]
      socket.onopen?.()
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'transcriber_error' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'still working' }) })

      socket.close = () => {
         socket.closeCalls += 1
         throw new Error(`close failed ${closeSentinel}`)
      }
      socket.onclose?.()

      expect(socket.closeCalls).toBe(1)
      expect(eventsLog).toEqual(['error:provider:false', 'final:still working', 'error:transport:true', 'close'])
      expect(errors).toHaveLength(2)
      expect(errors[0].code).toBe('provider')
      expect(errors[0].terminal).toBe(false)
      expect(errors[1].code).toBe('transport')
      expect(errors[1].message).toBe('ElevenLabs transport failure')
      expect(errors[1].terminal).toBe(true)
      for (const key of Object.getOwnPropertyNames(errors[1])) {
         const value = (errors[1] as unknown as Record<string, unknown>)[key]
         expect(String(value)).not.toContain(closeSentinel)
      }
   })

   it('does not emit a duplicate transport error when socket.close throws during a fatal provider error sequence', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}:${error.terminal}`)
            },
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]
      socket.onopen?.()
      socket.close = () => {
         socket.closeCalls += 1
         throw new Error('close failed after fatal auth error')
      }
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'auth_error' }) })

      expect(socket.closeCalls).toBe(1)
      expect(eventsLog).toEqual(['error:auth:true', 'close'])
      expect(errors).toHaveLength(1)
   })

   it('discards queued audio on abort before open and ignores all late socket callbacks after close', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onReady: () => eventsLog.push('ready'),
            onPartial: (text) => eventsLog.push(`partial:${text}`),
            onFinal: (text) => eventsLog.push(`final:${text}`),
            onError: (error) => eventsLog.push(`error:${error.code}`),
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]

      session.sendAudio(asciiBytes('queued'))
      session.close()

      // Late callbacks after close must be completely ignored.
      socket.onopen?.()
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'session_started' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: 'late' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'late final' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'auth_error' }) })
      socket.onerror?.()
      socket.onclose?.()

      expect(socket.sent).toEqual([])
      expect(eventsLog).toEqual(['close'])
   })

   it('emits no events after close when closed on an open session', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onReady: () => eventsLog.push('ready'),
            onPartial: (text) => eventsLog.push(`partial:${text}`),
            onFinal: (text) => eventsLog.push(`final:${text}`),
            onError: (error) => eventsLog.push(`error:${error.code}`),
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]
      socket.onopen?.()
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'session_started' }) })
      session.close()

      socket.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: 'after' }) })
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'after final' }) })
      socket.onerror?.()
      socket.onclose?.()

      expect(eventsLog).toEqual(['ready', 'close'])
   })

   it('isolates throwing user callbacks without corrupting adapter state', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const eventsLog: string[] = []
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })

      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onPartial: () => {
               throw new Error('consumer UI bug')
            },
            onFinal: (text) => eventsLog.push(`final:${text}`),
            onError: (error) => eventsLog.push(`error:${error.code}`),
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]
      socket.onopen?.()

      expect(() =>
         socket.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: 'hi' }) }),
      ).not.toThrow()
      socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'hi there' }) })
      session.sendAudio(asciiBytes('ok'))

      expect(socket.sent).toHaveLength(1)
      expect(eventsLog).toEqual(['final:hi there'])
   })

   it('contains rejected promises from async callbacks directly and through BargeIn and withLatency', async () => {
      const unhandledRejections: unknown[] = []
      const onUnhandledRejection = (reason: unknown): void => {
         unhandledRejections.push(reason)
      }
      process.on('unhandledRejection', onUnhandledRejection)

      try {
         const runCase = async (wrap: boolean): Promise<void> => {
            const { factory, sockets } = fakeWebSocketFactory()
            const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
            const observedErrors: SpeechToTextError[] = []
            let closeCount = 0

            const baseEvents: SpeechToTextEventsInterface = {
               onReady: async (): Promise<void> => {
                  throw new Error('async ready bug')
               },
               onPartial: async (): Promise<void> => {
                  throw new Error('async partial bug')
               },
               onFinal: async (): Promise<void> => {
                  throw new Error('async final bug')
               },
               onError: async (error: SpeechToTextError): Promise<void> => {
                  observedErrors.push(error)
                  throw new Error('async error bug')
               },
               onClose: async (): Promise<void> => {
                  closeCount += 1
                  throw new Error('async close bug')
               },
            }

            let events = baseEvents
            if (wrap) {
               const fakeSynthesizer: SpeechSynthesizerInterface = {
                  id: 'fake',
                  isAvailable: async () => true,
                  prepare: () => ({
                     play: async (): Promise<SpeechEndReason> => 'completed',
                     cancel: () => undefined,
                  }),
               }
               const controller = new SpeechController([fakeSynthesizer])
               const bargeIn = new BargeIn(controller)
               const tracker = createLatencyTracker(() => 100)
               events = withLatency(bargeIn.attach(baseEvents), tracker)
            }

            const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, events)
            const socket = sockets[0]
            socket.onopen?.()

            socket.onmessage?.({ data: JSON.stringify({ message_type: 'session_started' }) })
            socket.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: 'hello' }) })
            socket.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'hello world' }) })
            socket.onmessage?.({ data: JSON.stringify({ message_type: 'transcriber_error' }) })

            // Adapter state stays intact after async callback rejections.
            session.sendAudio(asciiBytes('ok'))
            expect(socket.sent).toHaveLength(1)

            session.close()
            await new Promise((resolve) => setTimeout(resolve, 0))

            expect(observedErrors).toHaveLength(1)
            expect(observedErrors[0].code).toBe('provider')
            expect(closeCount).toBe(1)
         }

         await runCase(false)
         await runCase(true)
         expect(unhandledRejections).toEqual([])
      } finally {
         process.off('unhandledRejection', onUnhandledRejection)
      }
   })

   it('validates maxBufferedBytes as a positive integer at construction', () => {
      const { factory } = fakeWebSocketFactory()
      const invalidValues = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]

      for (const maxBufferedBytes of invalidValues) {
         let caught: unknown
         try {
            new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme', maxBufferedBytes })
         } catch (error) {
            caught = error
         }
         expect(caught).toBeInstanceOf(SpeechToTextError)
         if (caught instanceof SpeechToTextError) {
            expect(caught.code).toBe('input')
         }
      }
   })

   it('enforces maxBufferedBytes on queued audio before open and keeps the session open', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const firstChunk = new Uint8Array(6)
      const secondChunk = new Uint8Array(4)
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: encodedAudioFrameBytes(firstChunk) + encodedAudioFrameBytes(secondChunk),
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]

      session.sendAudio(firstChunk)
      session.sendAudio(secondChunk)

      let fullError: unknown
      try {
         session.sendAudio(new Uint8Array(1))
      } catch (error) {
         fullError = error
      }
      expect(fullError).toBeInstanceOf(SpeechToTextError)
      if (fullError instanceof SpeechToTextError) {
         expect(fullError.code).toBe('backpressure')
         expect(fullError.message).toBe('audio buffer full')
         expect(fullError.terminal).toBe(false)
      }

      // Session stays open: flushing on open delivers the two accepted chunks and allows new audio.
      socket.onopen?.()
      expect(socket.sent).toHaveLength(2)
      session.sendAudio(new Uint8Array(4))
      expect(socket.sent).toHaveLength(3)
   })

   it('enforces maxBufferedBytes using socket.bufferedAmount after open and allows audio once drained', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const chunk = new Uint8Array(4)
      const frameBytes = encodedAudioFrameBytes(chunk)
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: frameBytes + 20,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]
      socket.bufferedAmount = 0
      socket.onopen?.()

      socket.bufferedAmount = 20
      session.sendAudio(chunk)
      expect(socket.sent).toHaveLength(1)

      socket.bufferedAmount = 21
      let fullError: unknown
      try {
         session.sendAudio(chunk)
      } catch (error) {
         fullError = error
      }
      expect(fullError).toBeInstanceOf(SpeechToTextError)
      if (fullError instanceof SpeechToTextError) {
         expect(fullError.code).toBe('backpressure')
         expect(fullError.message).toBe('audio buffer full')
         expect(fullError.terminal).toBe(false)
      }
      expect(socket.sent).toHaveLength(1)

      // Draining bufferedAmount allows sending again.
      socket.bufferedAmount = 10
      session.sendAudio(chunk)
      expect(socket.sent).toHaveLength(2)
   })

   it('fails closed with backpressure after open when transport bufferedAmount is missing or invalid', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const chunk = new Uint8Array(4)
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: encodedAudioFrameBytes(chunk) * 4,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]
      delete (socket as unknown as { bufferedAmount?: number }).bufferedAmount
      socket.onopen?.()

      let missingError: unknown
      try {
         session.sendAudio(chunk)
      } catch (error) {
         missingError = error
      }
      expect(missingError).toBeInstanceOf(SpeechToTextError)
      if (missingError instanceof SpeechToTextError) {
         expect(missingError.code).toBe('backpressure')
         expect(missingError.message).toBe('audio buffer full')
         expect(missingError.terminal).toBe(false)
      }
      expect(socket.sent).toEqual([])

      for (const badValue of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
         socket.bufferedAmount = badValue
         expect(() => session.sendAudio(chunk)).toThrow(SpeechToTextError)
      }
      expect(socket.sent).toEqual([])
   })

   it('refuses an oversized chunk with backpressure before encoding Base64 or JSON', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const chunk = new Uint8Array(64)
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: encodedAudioFrameBytes(chunk) - 1,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]
      socket.onopen?.()

      const stringifySpy = jest.spyOn(JSON, 'stringify')
      try {
         let caught: unknown
         try {
            session.sendAudio(chunk)
         } catch (error) {
            caught = error
         }
         expect(caught).toBeInstanceOf(SpeechToTextError)
         if (caught instanceof SpeechToTextError) {
            expect(caught.code).toBe('backpressure')
            expect(caught.message).toBe('audio buffer full')
            expect(caught.terminal).toBe(false)
         }
         expect(stringifySpy).not.toHaveBeenCalled()
         expect(socket.sent).toEqual([])
      } finally {
         stringifySpy.mockRestore()
      }
   })

   it('throws backpressure on saturated endUtterance without emitting onError and sends commit once on retry', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const commitBytes = encodedCommitFrameBytes()
      const errors: SpeechToTextError[] = []
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: commitBytes,
      })
      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         { onError: (error) => errors.push(error) },
      )
      const socket = sockets[0]
      socket.onopen?.()
      socket.bufferedAmount = 1

      let caught: unknown
      try {
         session.endUtterance()
      } catch (error) {
         caught = error
      }
      expect(caught).toBeInstanceOf(SpeechToTextError)
      if (caught instanceof SpeechToTextError) {
         expect(caught.code).toBe('backpressure')
         expect(caught.message).toBe('audio buffer full')
         expect(caught.terminal).toBe(false)
      }
      expect(errors).toEqual([])
      expect(socket.sent).toEqual([])

      socket.bufferedAmount = 0
      session.endUtterance()
      expect(socket.sent).toEqual([
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true }),
      ])
   })

   it('refuses repeated zero-length chunks before open once the encoded budget is reached', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const emptyChunk = new Uint8Array(0)
      const emptyFrameBytes = encodedAudioFrameBytes(emptyChunk)
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: emptyFrameBytes * 2,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]

      session.sendAudio(emptyChunk)
      session.sendAudio(emptyChunk)

      let fullError: unknown
      try {
         session.sendAudio(emptyChunk)
      } catch (error) {
         fullError = error
      }
      expect(fullError).toBeInstanceOf(SpeechToTextError)
      if (fullError instanceof SpeechToTextError) {
         expect(fullError.code).toBe('backpressure')
         expect(fullError.message).toBe('audio buffer full')
         expect(fullError.terminal).toBe(false)
      }

      // Nothing extra queued and session remains open.
      socket.onopen?.()
      expect(socket.sent).toHaveLength(2)
   })

   it('refuses repeated endUtterance calls before open once the encoded budget is reached', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const commitBytes = encodedCommitFrameBytes()
      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: commitBytes * 2,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]

      session.endUtterance()
      session.endUtterance()

      let fullError: unknown
      try {
         session.endUtterance()
      } catch (error) {
         fullError = error
      }
      expect(fullError).toBeInstanceOf(SpeechToTextError)
      if (fullError instanceof SpeechToTextError) {
         expect(fullError.code).toBe('backpressure')
         expect(fullError.message).toBe('audio buffer full')
         expect(fullError.terminal).toBe(false)
      }

      // Nothing extra queued and session remains open.
      socket.onopen?.()
      expect(socket.sent).toEqual([
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true }),
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true }),
      ])
   })

   it('refuses a frame whose base64 and JSON expansion exceeds maxBufferedBytes even when raw audio fits', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const chunk = new Uint8Array(6)
      const encodedBytes = encodedAudioFrameBytes(chunk)
      const maxBufferedBytes = encodedBytes - 1
      expect(chunk.byteLength).toBeLessThan(maxBufferedBytes)

      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]

      let fullError: unknown
      try {
         session.sendAudio(chunk)
      } catch (error) {
         fullError = error
      }
      expect(fullError).toBeInstanceOf(SpeechToTextError)
      if (fullError instanceof SpeechToTextError) {
         expect(fullError.code).toBe('backpressure')
         expect(fullError.message).toBe('audio buffer full')
         expect(fullError.terminal).toBe(false)
      }

      // Session stays open and nothing was queued or sent.
      socket.onopen?.()
      expect(socket.sent).toEqual([])
      session.sendAudio(new Uint8Array(0))
      expect(socket.sent).toHaveLength(1)
   })

   it('reports terminal backpressure and closes without sending when bufferedAmount is already high at open', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const firstChunk = asciiBytes('one')
      const secondChunk = asciiBytes('two')
      const queuedBytes = encodedAudioFrameBytes(firstChunk) + encodedAudioFrameBytes(secondChunk)
      const eventsLog: string[] = []
      const errors: SpeechToTextError[] = []

      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: queuedBytes + 10,
      })
      const session = provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         {
            onError: (error) => {
               errors.push(error)
               eventsLog.push(`error:${error.code}`)
            },
            onClose: () => eventsLog.push('close'),
         },
      )
      const socket = sockets[0]

      session.sendAudio(firstChunk)
      session.sendAudio(secondChunk)
      socket.bufferedAmount = 11
      socket.onopen?.()

      expect(socket.sent).toEqual([])
      expect(socket.closeCalls).toBe(1)
      expect(eventsLog).toEqual(['error:backpressure', 'close'])
      expect(errors).toHaveLength(1)
      expect(errors[0].code).toBe('backpressure')
      expect(errors[0].message).toBe('audio buffer full')
      expect(errors[0].terminal).toBe(true)

      let closedError: unknown
      try {
         session.sendAudio(asciiBytes('three'))
      } catch (error) {
         closedError = error
      }
      expect(closedError).toBeInstanceOf(SpeechToTextError)
      if (closedError instanceof SpeechToTextError) {
         expect(closedError.code).toBe('closed')
      }
   })

   it('flushes queued frames in order on open and frees the encoded budget', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const firstChunk = asciiBytes('foo')
      const secondChunk = asciiBytes('bar')
      const totalQueued =
         encodedAudioFrameBytes(firstChunk) + encodedAudioFrameBytes(secondChunk) + encodedCommitFrameBytes()

      const provider = new ElevenLabsSpeechToText({
         webSocketFactory: factory,
         apiKey: 'sk_acme',
         maxBufferedBytes: totalQueued,
      })
      const session = provider.open({ sampleRate: 16000, endOfUtterance: 'manual' }, {})
      const socket = sockets[0]

      session.sendAudio(firstChunk)
      session.sendAudio(secondChunk)
      session.endUtterance()

      expect(() => session.sendAudio(new Uint8Array(0))).toThrow(SpeechToTextError)

      socket.bufferedAmount = 0
      socket.onopen?.()

      expect(socket.sent).toEqual([
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: 'Zm9v' }),
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: 'YmFy' }),
         JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true }),
      ])

      // Budget freed up after flush: new frames up to maxBufferedBytes are accepted.
      session.sendAudio(firstChunk)
      session.endUtterance()
      expect(socket.sent).toHaveLength(5)
   })
})
