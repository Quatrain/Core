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
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const KNOWN_NON_ERROR_MESSAGE_TYPES = new Set<string>([
   'eager_end_of_turn',
   'turn_resumed',
   'committed_transcript_with_timestamps',
   'keyterms_updated',
   'scribe_warning',
])

/** Minimal WebSocket subset compatible with both browser `WebSocket` and Node `ws`. */
export interface WebSocketLike {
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
 * Maps an ElevenLabs realtime `message_type` and frame payload to a normalized {@link SpeechToTextErrorCode}.
 *
 * @param messageType - Provider event type string.
 * @param frame - Parsed JSON frame record.
 * @returns Normalized error code, or `null` when the message type is not an error.
 */
function mapElevenLabsErrorCode(
   messageType: string,
   frame: Record<string, unknown>,
): SpeechToTextErrorCode | null {
   if (KNOWN_NON_ERROR_MESSAGE_TYPES.has(messageType)) {
      return null
   }
   if (messageType === 'auth_error' || messageType === 'unaccepted_terms') {
      return 'auth'
   }
   if (messageType === 'quota_exceeded') {
      return 'quota'
   }
   if (
      messageType === 'rate_limited' ||
      messageType === 'throttled' ||
      messageType === 'resource_exhausted' ||
      messageType === 'queue_overflow' ||
      messageType.startsWith('commit_throttled')
   ) {
      return 'rate_limited'
   }
   if (
      messageType === 'input_error' ||
      messageType === 'chunk_size_exceeded' ||
      messageType === 'insufficient_audio_activity'
   ) {
      return 'input'
   }
   if (messageType === 'session_time_limit_exceeded' || messageType.includes('error')) {
      return 'provider'
   }
   if (typeof frame.error === 'string' || isRecord(frame.error)) {
      return 'provider'
   }
   return null
}

/**
 * Streaming speech-to-text adapter for ElevenLabs Scribe v2 Realtime WebSocket API.
 * Supports server-side authentication via `apiKey` (`xi-api-key` header) and browser-side
 * authentication via single-use `token` query parameter.
 */
export class ElevenLabsSpeechToText implements SpeechToTextProviderInterface {
   /** Stable provider identifier. */
   readonly id = 'elevenlabs'

   private readonly webSocketFactory: WebSocketFactory
   private readonly apiKey?: string
   private readonly token?: string
   private readonly modelId: string
   private readonly baseUrl: string

   /**
    * Creates an ElevenLabs realtime speech-to-text provider.
    * Throws {@link SpeechToTextError} with code `'auth'` unless exactly one of `apiKey` or `token` is provided.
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
      this.webSocketFactory = options.webSocketFactory
      this.apiKey = hasApiKey ? apiKey : undefined
      this.token = hasToken ? token : undefined
      this.modelId = options.modelId ?? DEFAULT_MODEL_ID
      this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
   }

   /**
    * Opens a realtime streaming transcription session over WebSocket.
    *
    * @param options - Audio sample rate, optional locale, and commit strategy.
    * @param events - Lifecycle and transcript callbacks.
    * @returns The active transcription session.
    */
   open(options: SpeechToTextOptionsInterface, events: SpeechToTextEventsInterface): SpeechToTextSessionInterface {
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
      const socket = this.webSocketFactory(url, headers)

      let opened = false
      let closed = false
      let closeEmitted = false
      let malformedErrorEmitted = false
      const queue: string[] = []

      const emitClose = (): void => {
         closed = true
         queue.length = 0
         if (!closeEmitted) {
            closeEmitted = true
            events.onClose?.()
         }
      }

      const sendFrame = (frame: string): void => {
         if (opened) {
            socket.send(frame)
         } else {
            queue.push(frame)
         }
      }

      const emitMalformedOnce = (): void => {
         if (!malformedErrorEmitted) {
            malformedErrorEmitted = true
            events.onError?.(new SpeechToTextError('provider', 'ElevenLabs malformed_frame'))
         }
      }

      socket.onopen = () => {
         if (closed) {
            return
         }
         opened = true
         while (queue.length > 0 && !closed) {
            const frame = queue.shift()
            if (frame !== undefined) {
               socket.send(frame)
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
            events.onReady?.()
            return
         }
         if (messageType === 'partial_transcript') {
            const text = typeof parsed.text === 'string' ? parsed.text : ''
            if (text.length > 0) {
               events.onPartial?.(text)
            }
            return
         }
         if (messageType === 'committed_transcript') {
            const text = typeof parsed.text === 'string' ? parsed.text : ''
            events.onFinal?.(text)
            return
         }
         const errorCode = mapElevenLabsErrorCode(messageType, parsed)
         if (errorCode !== null) {
            events.onError?.(new SpeechToTextError(errorCode, `ElevenLabs ${messageType}`))
         }
      }

      socket.onerror = () => {
         if (!closed) {
            events.onError?.(new SpeechToTextError('transport', 'ElevenLabs transport_error'))
         }
      }

      socket.onclose = () => {
         emitClose()
      }

      return {
         sendAudio(chunk: Uint8Array): void {
            if (closed) {
               throw new SpeechToTextError('closed', 'Speech-to-text session is closed')
            }
            sendFrame(
               JSON.stringify({
                  message_type: 'input_audio_chunk',
                  audio_base_64: encodeBase64(chunk),
               }),
            )
         },
         endUtterance(): void {
            if (closed) {
               return
            }
            sendFrame(
               JSON.stringify({
                  message_type: 'input_audio_chunk',
                  audio_base_64: '',
                  commit: true,
               }),
            )
         },
         close(): void {
            if (closed) {
               return
            }
            closed = true
            queue.length = 0
            socket.close()
            emitClose()
         },
      }
   }
}
