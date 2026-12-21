import { SpeechToTextError, type SpeechToTextErrorCode } from '@quatrain/speech'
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

   it('maps provider error types to normalized codes without leaking raw server text', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const errors: SpeechToTextError[] = []

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         { onError: (error) => errors.push(error) },
      )
      const socket = sockets[0]

      const cases: [string, SpeechToTextErrorCode][] = [
         ['auth_error', 'auth'],
         ['unaccepted_terms', 'auth'],
         ['quota_exceeded', 'quota'],
         ['rate_limited', 'rate_limited'],
         ['throttled', 'rate_limited'],
         ['resource_exhausted', 'rate_limited'],
         ['queue_overflow', 'rate_limited'],
         ['commit_throttled', 'rate_limited'],
         ['commit_throttled_burst', 'rate_limited'],
         ['input_error', 'input'],
         ['chunk_size_exceeded', 'input'],
         ['insufficient_audio_activity', 'input'],
         ['session_time_limit_exceeded', 'provider'],
         ['transcriber_error', 'provider'],
      ]

      const fakeSecret = 'sk_fake_secret_987654321'
      for (const [messageType] of cases) {
         socket.onmessage?.({
            data: JSON.stringify({
               message_type: messageType,
               error: `sensitive raw server details ${fakeSecret}`,
            }),
         })
      }

      expect(errors).toHaveLength(cases.length)
      for (let index = 0; index < cases.length; index++) {
         const [messageType, expectedCode] = cases[index]
         expect(errors[index].code).toBe(expectedCode)
         expect(errors[index].message).toBe(`ElevenLabs ${messageType}`)
         expect(errors[index].message).not.toContain('sensitive')
         expect(errors[index].message).not.toContain(fakeSecret)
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
      expect(errors[0].message).toBe('ElevenLabs unknown_string_failure')
      expect(errors[0].message).not.toContain(fakeSecret)
      expect(errors[1].code).toBe('provider')
      expect(errors[1].message).toBe('ElevenLabs unknown_object_failure')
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

   it('emits provider error once for non-JSON frames and transport error on socket onerror', () => {
      const { factory, sockets } = fakeWebSocketFactory()
      const provider = new ElevenLabsSpeechToText({ webSocketFactory: factory, apiKey: 'sk_acme' })
      const errors: SpeechToTextError[] = []

      provider.open(
         { sampleRate: 16000, endOfUtterance: 'manual' },
         { onError: (error) => errors.push(error) },
      )
      const socket = sockets[0]

      socket.onmessage?.({ data: 'not json {' })
      socket.onmessage?.({ data: 'still not json {' })
      socket.onerror?.()

      expect(errors.map((e) => e.code)).toEqual(['provider', 'transport'])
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
})
