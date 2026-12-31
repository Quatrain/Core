import {
   SpeechToTextError,
   type SpeechToTextErrorCode,
   type SpeechToTextEventsInterface,
   type SpeechToTextOptionsInterface,
   type SpeechToTextProviderInterface,
   type SpeechToTextSessionInterface,
} from '@quatrain/speech'

const DEFAULT_MODEL_ID = 'scribe_v2_realtime'
const DEFAULT_BASE_URL = 'wss://api.elevenlabs.io'
const DEFAULT_MAX_BUFFERED_BYTES = 1_048_576
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const TEXT_ENCODER = new TextEncoder()
const EMPTY_AUDIO_FRAME = JSON.stringify({
   message_type: 'input_audio_chunk',
   audio_base_64: '',
})
const EMPTY_AUDIO_FRAME_BYTES = TEXT_ENCODER.encode(EMPTY_AUDIO_FRAME).byteLength
const COMMIT_FRAME = JSON.stringify({
   message_type: 'input_audio_chunk',
   audio_base_64: '',
   commit: true,
})
const COMMIT_FRAME_BYTES = TEXT_ENCODER.encode(COMMIT_FRAME).byteLength
const KNOWN_NON_ERROR_MESSAGE_TYPES = new Set<string>([
   'eager_end_of_turn',
   'turn_resumed',
   'committed_transcript_with_timestamps',
   'keyterms_updated',
   'scribe_warning',
])

interface MappedProviderErrorInterface {
   code: SpeechToTextErrorCode
   message: string
   terminal: boolean
}

interface QueuedFrameInterface {
   frame: string
   encodedBytes: number
}

const KNOWN_ERROR_TYPES = new Map<string, MappedProviderErrorInterface>([
   ['auth_error', { code: 'auth', message: 'ElevenLabs auth_error', terminal: true }],
   ['unaccepted_terms', { code: 'auth', message: 'ElevenLabs unaccepted_terms', terminal: true }],
   ['quota_exceeded', { code: 'quota', message: 'ElevenLabs quota_exceeded', terminal: true }],
   ['rate_limited', { code: 'rate_limited', message: 'ElevenLabs rate_limited', terminal: false }],
   ['throttled', { code: 'rate_limited', message: 'ElevenLabs throttled', terminal: false }],
   ['resource_exhausted', { code: 'rate_limited', message: 'ElevenLabs resource_exhausted', terminal: false }],
   ['queue_overflow', { code: 'rate_limited', message: 'ElevenLabs queue_overflow', terminal: false }],
   ['commit_throttled', { code: 'rate_limited', message: 'ElevenLabs commit_throttled', terminal: false }],
   ['input_error', { code: 'input', message: 'ElevenLabs input_error', terminal: false }],
   ['chunk_size_exceeded', { code: 'input', message: 'ElevenLabs chunk_size_exceeded', terminal: false }],
   ['insufficient_audio_activity', { code: 'input', message: 'ElevenLabs insufficient_audio_activity', terminal: false }],
   ['session_time_limit_exceeded', { code: 'provider', message: 'ElevenLabs session_time_limit_exceeded', terminal: true }],
   ['error', { code: 'provider', message: 'ElevenLabs error', terminal: false }],
   ['transcriber_error', { code: 'provider', message: 'ElevenLabs transcriber_error', terminal: false }],
])

/** Minimal WebSocket subset compatible with both browser `WebSocket` and Node `ws`. */
export interface WebSocketLike {
   /** Number of bytes queued by the transport but not yet transmitted. */
   readonly bufferedAmount: number
   /** Sends a UTF-8 text frame. */
   send(data: string): void
   /** Closes the underlying WebSocket connection. */
   close(): void
   /** Invoked when the connection opens. */
   onopen: ((event?: unknown) => void) | null
   /** Invoked when a frame arrives from the server. */
   onmessage: ((event: { data: unknown }) => void) | null
   /** Invoked when a transport error occurs. */
   onerror: ((event?: unknown) => void) | null
   /** Invoked when the connection closes. */
   onclose: ((event?: unknown) => void) | null
}

/** Factory creating a WebSocket connection with the given URL and request headers. */
export type WebSocketFactory = (url: string, headers: Record<string, string>) => WebSocketLike

/** Configuration for {@link ElevenLabsSpeechToText}. */
export interface ElevenLabsSpeechToTextOptionsInterface {
   /** WebSocket constructor wrapper (browser `WebSocket` or Node `ws`). */
   webSocketFactory: WebSocketFactory
   /** Server-side API key, transmitted exclusively via the `xi-api-key` header. */
   apiKey?: string
   /** Client-side single-use token, transmitted via the `token` query parameter. */
   token?: string
   /** Realtime model identifier (defaults to `'scribe_v2_realtime'`). */
   modelId?: string
   /** WebSocket API origin (defaults to `'wss://api.elevenlabs.io'`). */
   baseUrl?: string
   /** Maximum pending encoded frame bytes before `sendAudio` or `endUtterance` rejects with `'backpressure'` (defaults to `1_048_576`). */
   maxBufferedBytes?: number
}

/**
 * Pure RFC 4648 base64 encoder without Node `Buffer` or browser `btoa` dependencies.
 *
 * @param bytes - Input byte buffer.
 * @returns Standard base64 string with `=` padding.
 */
export function encodeBase64(bytes: Uint8Array): string {
   let output = ''
   for (let index = 0; index < bytes.length; index += 3) {
      const byte0 = bytes[index]
      const hasByte1 = index + 1 < bytes.length
      const hasByte2 = index + 2 < bytes.length
      const byte1 = hasByte1 ? bytes[index + 1] : 0
      const byte2 = hasByte2 ? bytes[index + 2] : 0
      const triplet = (byte0 << 16) | (byte1 << 8) | byte2

      output += BASE64_ALPHABET[(triplet >> 18) & 0x3f]
      output += BASE64_ALPHABET[(triplet >> 12) & 0x3f]
      output += hasByte1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '='
      output += hasByte2 ? BASE64_ALPHABET[triplet & 0x3f] : '='
   }
   return output
}

/**
 * Type guard verifying that a parsed JSON value is a non-null plain object.
 *
 * @param value - Unknown value from `JSON.parse`.
 * @returns `true` when `value` is a key-value record.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
   return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Type guard verifying that a value is a Promise-like thenable.
 *
 * @param value - Unknown return value from a consumer callback.
 * @returns `true` when `value` exposes a callable `.then` method.
 */
function isThenable(value: unknown): value is PromiseLike<unknown> {
   if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
      return false
   }
   return 'then' in value && typeof value.then === 'function'
}

/**
 * Extracts the ISO language subtag from an optional BCP 47 locale string.
 *
 * @param locale - Optional locale such as `fr-FR` or `en-US`.
 * @returns Lowercase language subtag, or `undefined` when empty.
 */
function extractLanguageCode(locale?: string): string | undefined {
   if (!locale) {
      return undefined
   }
   const language = locale.trim().split(/[-_]/)[0]?.toLowerCase()
   if (!language) {
      return undefined
   }
   return language
}

/**
 * Maps an ElevenLabs realtime `message_type` and frame payload to a normalized error code and
 * fixed allow-listed message so raw server text is never forwarded to callers.
 *
 * @param messageType - Provider event type string.
 * @param frame - Parsed JSON frame record.
 * @returns Normalized error descriptor, or `null` when the message type is not an error.
 */
function mapElevenLabsError(
   messageType: string,
   frame: Record<string, unknown>,
): MappedProviderErrorInterface | null {
   if (KNOWN_NON_ERROR_MESSAGE_TYPES.has(messageType)) {
      return null
   }
   const known = KNOWN_ERROR_TYPES.get(messageType)
   if (known) {
      return known
   }
   if (messageType.startsWith('commit_throttled')) {
      return { code: 'rate_limited', message: 'ElevenLabs commit_throttled', terminal: false }
   }
   if (messageType.includes('error') || typeof frame.error === 'string' || isRecord(frame.error)) {
      return { code: 'provider', message: 'ElevenLabs provider error', terminal: false }
   }
   return null
}

/**
 * Streaming speech-to-text adapter for ElevenLabs Scribe v2 Realtime WebSocket API.
 * Supports server-side authentication via `apiKey` (`xi-api-key` header, reusable across any
 * number of sessions) and browser-side authentication via a single-use `token` query parameter
 * (one session per provider instance; create a new provider per token).
 */
export class ElevenLabsSpeechToText implements SpeechToTextProviderInterface {
   /** Stable provider identifier. */
   readonly id = 'elevenlabs'

   private readonly webSocketFactory: WebSocketFactory
   private readonly apiKey?: string
   private readonly token?: string
   private readonly modelId: string
   private readonly baseUrl: string
   private readonly maxBufferedBytes: number
   private tokenUsed = false

   /**
    * Creates an ElevenLabs realtime speech-to-text provider.
    * Throws {@link SpeechToTextError} with code `'auth'` unless exactly one of `apiKey` or `token` is provided,
    * or with code `'input'` when `maxBufferedBytes` is not a positive integer.
    *
    * @param options - Provider configuration and WebSocket factory.
    */
   constructor(options: ElevenLabsSpeechToTextOptionsInterface) {
      const apiKey = options.apiKey?.trim()
      const token = options.token?.trim()
      const hasApiKey = Boolean(apiKey)
      const hasToken = Boolean(token)
      if (hasApiKey === hasToken) {
         throw new SpeechToTextError('auth', 'Provide either apiKey or token, not both')
      }
      const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES
      if (!Number.isInteger(maxBufferedBytes) || maxBufferedBytes <= 0) {
         throw new SpeechToTextError('input', 'maxBufferedBytes must be a positive integer')
      }
      this.webSocketFactory = options.webSocketFactory
      this.apiKey = hasApiKey ? apiKey : undefined
      this.token = hasToken ? token : undefined
      this.modelId = options.modelId ?? DEFAULT_MODEL_ID
      this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
      this.maxBufferedBytes = maxBufferedBytes
   }

   /**
    * Opens a realtime streaming transcription session over WebSocket.
    * In `token` mode, throws {@link SpeechToTextError} with code `'auth'` synchronously on a second
    * call without invoking `webSocketFactory` (create a new provider per single-use token).
    *
    * @param options - Audio sample rate, optional locale, and commit strategy.
    * @param events - Lifecycle and transcript callbacks.
    * @returns The active transcription session.
    */
   open(options: SpeechToTextOptionsInterface, events: SpeechToTextEventsInterface): SpeechToTextSessionInterface {
      if (this.token !== undefined) {
         if (this.tokenUsed) {
            throw new SpeechToTextError('auth', 'ElevenLabs token already used')
         }
         this.tokenUsed = true
      }

      const params = new URLSearchParams()
      params.set('model_id', this.modelId)
      params.set('audio_format', `pcm_${options.sampleRate}`)
      params.set('commit_strategy', options.endOfUtterance === 'provider' ? 'vad' : 'manual')

      const languageCode = extractLanguageCode(options.locale)
      if (languageCode) {
         params.set('language_code', languageCode)
      }
      if (this.token) {
         params.set('token', this.token)
      }

      const headers: Record<string, string> = this.apiKey ? { 'xi-api-key': this.apiKey } : {}
      const url = `${this.baseUrl}/v1/speech-to-text/realtime?${params.toString()}`
      const maxBufferedBytes = this.maxBufferedBytes

      let opened = false
      let closed = false
      let closeEmitted = false
      let socketCloseAttempted = false
      let malformedErrorEmitted = false
      let queuedBytes = 0
      const queue: QueuedFrameInterface[] = []

      const invokeCallback = (callback: (() => void | PromiseLike<void>) | undefined): void => {
         if (!callback) {
            return
         }
         try {
            const result: unknown = callback()
            if (isThenable(result)) {
               result.then(undefined, () => {
                  // Consumer callback rejections must not surface as unhandled rejections or break adapter state.
               })
            }
         } catch {
            // Consumer callback failures must not break adapter state.
         }
      }

      const emitClose = (): void => {
         closed = true
         queue.length = 0
         queuedBytes = 0
         if (!closeEmitted) {
            closeEmitted = true
            invokeCallback(() => events.onClose?.())
         }
      }

      let socket: WebSocketLike
      try {
         socket = this.webSocketFactory(url, headers)
      } catch {
         closed = true
         let userClosed = false
         queueMicrotask(() => {
            if (!userClosed) {
               invokeCallback(() =>
                  events.onError?.(
                     new SpeechToTextError('transport', 'ElevenLabs transport failure', { terminal: true }),
                  ),
               )
            }
            emitClose()
         })
         return {
            sendAudio(): void {
               throw new SpeechToTextError('closed', 'Speech-to-text session is closed')
            },
            endUtterance(): void {
               // Session failed to open and is already closed.
            },
            close(): void {
               userClosed = true
               emitClose()
            },
         }
      }

      const pendingBytes = (): number => {
         if (!opened) {
            return queuedBytes
         }
         const transportBytes = socket.bufferedAmount
         if (typeof transportBytes !== 'number' || !Number.isFinite(transportBytes) || transportBytes < 0) {
            return Number.POSITIVE_INFINITY
         }
         return queuedBytes + transportBytes
      }

      const safeCloseSocket = (suppressError: boolean): void => {
         if (socketCloseAttempted) {
            return
         }
         socketCloseAttempted = true
         try {
            socket.close()
         } catch {
            if (!suppressError && !closeEmitted) {
               invokeCallback(() =>
                  events.onError?.(
                     new SpeechToTextError('transport', 'ElevenLabs transport failure', { terminal: true }),
                  ),
               )
            }
         }
      }

      const terminateWithError = (code: SpeechToTextErrorCode, message: string): void => {
         if (closed) {
            return
         }
         closed = true
         queue.length = 0
         queuedBytes = 0
         invokeCallback(() => events.onError?.(new SpeechToTextError(code, message, { terminal: true })))
         safeCloseSocket(true)
         emitClose()
      }

      const deliverFrame = (frame: string, encodedBytes: number): void => {
         if (opened) {
            try {
               socket.send(frame)
            } catch {
               terminateWithError('transport', 'ElevenLabs transport failure')
            }
         } else {
            queue.push({ frame, encodedBytes })
            queuedBytes += encodedBytes
         }
      }

      const emitMalformedOnce = (): void => {
         if (!malformedErrorEmitted) {
            malformedErrorEmitted = true
            invokeCallback(() => events.onError?.(new SpeechToTextError('provider', 'ElevenLabs malformed_frame')))
         }
      }

      socket.onopen = () => {
         if (closed) {
            return
         }
         opened = true
         while (queue.length > 0 && !closed) {
            if (pendingBytes() > maxBufferedBytes) {
               terminateWithError('backpressure', 'audio buffer full')
               return
            }
            const item = queue.shift()
            if (item !== undefined) {
               queuedBytes = Math.max(0, queuedBytes - item.encodedBytes)
               try {
                  socket.send(item.frame)
               } catch {
                  terminateWithError('transport', 'ElevenLabs transport failure')
                  return
               }
            }
         }
      }

      socket.onmessage = (event) => {
         if (closed) {
            return
         }
         if (typeof event.data !== 'string') {
            emitMalformedOnce()
            return
         }
         let parsed: unknown
         try {
            parsed = JSON.parse(event.data)
         } catch {
            emitMalformedOnce()
            return
         }
         if (!isRecord(parsed)) {
            emitMalformedOnce()
            return
         }
         const messageType = parsed.message_type
         if (typeof messageType !== 'string') {
            return
         }
         if (messageType === 'session_started') {
            invokeCallback(() => events.onReady?.())
            return
         }
         if (messageType === 'partial_transcript') {
            const text = typeof parsed.text === 'string' ? parsed.text : ''
            if (text.length > 0) {
               invokeCallback(() => events.onPartial?.(text))
            }
            return
         }
         if (messageType === 'committed_transcript') {
            const text = typeof parsed.text === 'string' ? parsed.text : ''
            invokeCallback(() => events.onFinal?.(text))
            return
         }
         const mappedError = mapElevenLabsError(messageType, parsed)
         if (mappedError !== null) {
            if (mappedError.terminal) {
               terminateWithError(mappedError.code, mappedError.message)
            } else {
               invokeCallback(() => events.onError?.(new SpeechToTextError(mappedError.code, mappedError.message)))
            }
         }
      }

      socket.onerror = () => {
         terminateWithError('transport', 'ElevenLabs transport_error')
      }

      socket.onclose = () => {
         if (closed) {
            return
         }
         closed = true
         queue.length = 0
         queuedBytes = 0
         safeCloseSocket(false)
         emitClose()
      }

      return {
         sendAudio(chunk: Uint8Array): void {
            if (closed) {
               throw new SpeechToTextError('closed', 'Speech-to-text session is closed')
            }
            const encodedBytes = EMPTY_AUDIO_FRAME_BYTES + 4 * Math.ceil(chunk.byteLength / 3)
            if (pendingBytes() + encodedBytes > maxBufferedBytes) {
               throw new SpeechToTextError('backpressure', 'audio buffer full')
            }
            const frame = JSON.stringify({
               message_type: 'input_audio_chunk',
               audio_base_64: encodeBase64(chunk),
            })
            deliverFrame(frame, encodedBytes)
         },
         endUtterance(): void {
            if (closed) {
               return
            }
            if (pendingBytes() + COMMIT_FRAME_BYTES > maxBufferedBytes) {
               throw new SpeechToTextError('backpressure', 'audio buffer full')
            }
            deliverFrame(COMMIT_FRAME, COMMIT_FRAME_BYTES)
         },
         close(): void {
            if (closed) {
               return
            }
            closed = true
            queue.length = 0
            queuedBytes = 0
            safeCloseSocket(true)
            emitClose()
         },
      }
   }
}
