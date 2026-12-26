import {
   SpeechAudioError,
   type SpeechAudioErrorCode,
   type SpeechAudioProviderInterface,
   type SpeechAudioRequestOptionsInterface,
   type SpeechAudioResultInterface,
} from '@quatrain/speech'

const DEFAULT_MODEL_ID = 'eleven_flash_v2_5'
const DEFAULT_BASE_URL = 'https://api.elevenlabs.io'
const DEFAULT_OUTPUT_FORMAT: ElevenLabsOutputFormat = 'mp3_44100_128'
const MIN_SPEED = 0.7
const MAX_SPEED = 1.2

/** Minimal `fetch` signature (injectable in tests and server runtimes). */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** Supported ElevenLabs text-to-speech output formats. */
export type ElevenLabsOutputFormat =
   | 'mp3_44100_128'
   | 'mp3_22050_32'
   | 'pcm_16000'
   | 'pcm_22050'
   | 'pcm_24000'
   | 'pcm_44100'
   | 'ulaw_8000'

/** Voice tuning settings forwarded to ElevenLabs as snake_case `voice_settings`. */
export interface ElevenLabsVoiceSettingsInterface {
   /** Voice stability in `[0, 1]`. */
   stability?: number
   /** Similarity boost in `[0, 1]`. */
   similarityBoost?: number
   /** Style exaggeration in `[0, 1]`. */
   style?: number
   /** Enables speaker boost when set. */
   useSpeakerBoost?: boolean
}

/** Configuration for {@link ElevenLabsTextToSpeech}. */
export interface ElevenLabsTextToSpeechOptionsInterface {
   /** Server-side ElevenLabs API key, sent exclusively in the `xi-api-key` header. */
   apiKey: string
   /** HTTP `fetch` implementation. */
   fetchImpl: FetchLike
   /** Default ElevenLabs voice identifier (overridden by `options.voice` when non-empty). */
   voiceId: string
   /** Text-to-speech model identifier (defaults to `'eleven_flash_v2_5'`). */
   modelId?: string
   /** ElevenLabs REST API origin (defaults to `'https://api.elevenlabs.io'`). */
   baseUrl?: string
   /** Requested audio output format (defaults to `'mp3_44100_128'`). */
   outputFormat?: ElevenLabsOutputFormat
   /** Optional default voice tuning settings. */
   voiceSettings?: ElevenLabsVoiceSettingsInterface
}

interface ElevenLabsVoiceSettingsPayloadInterface {
   stability?: number
   similarity_boost?: number
   style?: number
   use_speaker_boost?: boolean
   speed?: number
}

interface ElevenLabsRequestBodyInterface {
   text: string
   model_id: string
   language_code?: string
   voice_settings?: ElevenLabsVoiceSettingsPayloadInterface
}

const OUTPUT_FORMAT_MIME: Record<ElevenLabsOutputFormat, string> = {
   mp3_44100_128: 'audio/mpeg',
   mp3_22050_32: 'audio/mpeg',
   pcm_16000: 'audio/L16;rate=16000;channels=1',
   pcm_22050: 'audio/L16;rate=22050;channels=1',
   pcm_24000: 'audio/L16;rate=24000;channels=1',
   pcm_44100: 'audio/L16;rate=44100;channels=1',
   ulaw_8000: 'audio/basic',
}

/**
 * Type guard verifying that a parsed JSON value is a non-null plain object.
 *
 * @param value - Unknown value from `response.json()`.
 * @returns `true` when `value` is a key-value record.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
   return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validates that an optional numeric voice setting lies within `[0, 1]`.
 *
 * @param value - Candidate setting value.
 * @param fieldName - Setting name used in the fixed error message.
 */
function validateUnitInterval(value: number | undefined, fieldName: string): void {
   if (value === undefined) {
      return
   }
   if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new SpeechAudioError('input', `${fieldName} must be between 0 and 1`)
   }
}

/**
 * Extracts the ISO language subtag from a BCP 47 locale string.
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
 * Inspects an error response body strictly to detect ElevenLabs `detail.status === 'quota_exceeded'`.
 * Never exposes body content in any error message.
 *
 * @param response - Non-2xx HTTP response.
 * @returns `true` when the JSON body reports `detail.status === 'quota_exceeded'`.
 */
async function hasQuotaExceededDetail(response: Response): Promise<boolean> {
   try {
      const parsed: unknown = await response.json()
      if (!isRecord(parsed) || !isRecord(parsed.detail)) {
         return false
      }
      return parsed.detail.status === 'quota_exceeded'
   } catch {
      return false
   }
}

/**
 * Maps a non-2xx ElevenLabs HTTP response to a normalized {@link SpeechAudioError}
 * with a fixed message (`ElevenLabs HTTP <status>`).
 *
 * @param response - Non-2xx HTTP response.
 * @returns Normalized error instance.
 */
async function mapHttpError(response: Response): Promise<SpeechAudioError> {
   const status = response.status
   let code: SpeechAudioErrorCode
   if (status === 402 || (await hasQuotaExceededDetail(response))) {
      code = 'quota'
   } else if (status === 401 || status === 403) {
      code = 'auth'
   } else if (status === 429) {
      code = 'rate_limited'
   } else if (status === 400 || status === 422) {
      code = 'input'
   } else {
      code = 'provider'
   }
   return new SpeechAudioError(code, `ElevenLabs HTTP ${status}`)
}

/**
 * Server-side text-to-speech audio provider backed by the ElevenLabs REST API.
 * Supports both buffered synthesis (`synthesize`) and chunked streaming (`stream`).
 * Keep the API key strictly on the server; browsers should call an application endpoint instead.
 */
export class ElevenLabsTextToSpeech implements SpeechAudioProviderInterface {
   /** Stable provider identifier. */
   readonly id = 'elevenlabs'

   private readonly apiKey: string
   private readonly fetchImpl: FetchLike
   private readonly voiceId: string
   private readonly modelId: string
   private readonly baseUrl: string
   private readonly outputFormat: ElevenLabsOutputFormat
   private readonly mimeType: string
   private readonly voiceSettings?: ElevenLabsVoiceSettingsInterface

   /**
    * Creates an ElevenLabs text-to-speech provider.
    * Throws {@link SpeechAudioError} (`'input'`) on an empty `apiKey` or `voiceId`,
    * a non-function `fetchImpl`, or a voice setting outside `[0, 1]`.
    *
    * @param options - Provider configuration and injected `fetch` implementation.
    */
   constructor(options: ElevenLabsTextToSpeechOptionsInterface) {
      const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : ''
      if (!apiKey) {
         throw new SpeechAudioError('input', 'apiKey is required')
      }
      const voiceId = typeof options.voiceId === 'string' ? options.voiceId.trim() : ''
      if (!voiceId) {
         throw new SpeechAudioError('input', 'voiceId is required')
      }
      if (typeof options.fetchImpl !== 'function') {
         throw new SpeechAudioError('input', 'fetchImpl must be a function')
      }
      if (options.voiceSettings) {
         validateUnitInterval(options.voiceSettings.stability, 'stability')
         validateUnitInterval(options.voiceSettings.similarityBoost, 'similarityBoost')
         validateUnitInterval(options.voiceSettings.style, 'style')
      }

      const outputFormat = options.outputFormat ?? DEFAULT_OUTPUT_FORMAT
      this.apiKey = apiKey
      this.fetchImpl = options.fetchImpl
      this.voiceId = voiceId
      this.modelId = options.modelId?.trim() || DEFAULT_MODEL_ID
      this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
      this.outputFormat = outputFormat
      this.mimeType = OUTPUT_FORMAT_MIME[outputFormat]
      this.voiceSettings = options.voiceSettings ? { ...options.voiceSettings } : undefined
   }

   /**
    * Builds the snake_case JSON request payload for ElevenLabs TTS.
    *
    * @param text - Non-empty text to synthesize.
    * @param options - Request speech options.
    * @returns Serialisable request payload.
    */
   private buildBody(text: string, options: SpeechAudioRequestOptionsInterface): ElevenLabsRequestBodyInterface {
      const payload: ElevenLabsRequestBodyInterface = {
         text,
         model_id: this.modelId,
      }
      const languageCode = extractLanguageCode(options.locale)
      if (languageCode) {
         payload.language_code = languageCode
      }

      const voiceSettings: ElevenLabsVoiceSettingsPayloadInterface = {}
      let hasVoiceSettings = false

      if (this.voiceSettings?.stability !== undefined) {
         voiceSettings.stability = this.voiceSettings.stability
         hasVoiceSettings = true
      }
      if (this.voiceSettings?.similarityBoost !== undefined) {
         voiceSettings.similarity_boost = this.voiceSettings.similarityBoost
         hasVoiceSettings = true
      }
      if (this.voiceSettings?.style !== undefined) {
         voiceSettings.style = this.voiceSettings.style
         hasVoiceSettings = true
      }
      if (this.voiceSettings?.useSpeakerBoost !== undefined) {
         voiceSettings.use_speaker_boost = this.voiceSettings.useSpeakerBoost
         hasVoiceSettings = true
      }
      if (
         typeof options.rate === 'number' &&
         Number.isFinite(options.rate) &&
         options.rate >= MIN_SPEED &&
         options.rate <= MAX_SPEED
      ) {
         voiceSettings.speed = options.rate
         hasVoiceSettings = true
      }

      if (hasVoiceSettings) {
         payload.voice_settings = voiceSettings
      }

      return payload
   }

   /**
    * Executes an ElevenLabs TTS HTTP request (buffered or streaming) and normalizes failures.
    *
    * @param text - Text to synthesize.
    * @param options - Request options and optional abort signal.
    * @param streaming - When `true`, targets the `/stream` endpoint.
    * @returns Successful HTTP `Response`.
    */
   private async performRequest(
      text: string,
      options: SpeechAudioRequestOptionsInterface,
      streaming: boolean,
   ): Promise<Response> {
      if (text.trim().length === 0) {
         throw new SpeechAudioError('input', 'text is empty')
      }
      if (options.signal?.aborted) {
         throw new SpeechAudioError('aborted', 'ElevenLabs request aborted')
      }

      const voice = options.voice && options.voice.trim().length > 0 ? options.voice.trim() : this.voiceId
      const params = new URLSearchParams()
      params.set('output_format', this.outputFormat)
      const suffix = streaming ? '/stream' : ''
      const url = `${this.baseUrl}/v1/text-to-speech/${encodeURIComponent(voice)}${suffix}?${params.toString()}`

      const init: RequestInit = {
         method: 'POST',
         headers: {
            'xi-api-key': this.apiKey,
            'content-type': 'application/json',
            accept: this.mimeType,
         },
         body: JSON.stringify(this.buildBody(text, options)),
         ...(options.signal ? { signal: options.signal } : {}),
      }

      let response: Response
      try {
         response = await this.fetchImpl(url, init)
      } catch {
         if (options.signal?.aborted) {
            throw new SpeechAudioError('aborted', 'ElevenLabs request aborted')
         }
         throw new SpeechAudioError('transport', 'ElevenLabs transport failure')
      }

      if (!response.ok) {
         throw await mapHttpError(response)
      }

      return response
   }

   /**
    * Synthesizes `text` into a complete audio buffer.
    *
    * @param text - Non-empty text to synthesize.
    * @param options - Speech options and optional abort signal.
    * @returns Complete audio bytes paired with the configured MIME type.
    */
   async synthesize(
      text: string,
      options: SpeechAudioRequestOptionsInterface,
   ): Promise<SpeechAudioResultInterface> {
      const response = await this.performRequest(text, options, false)
      let buffer: ArrayBuffer
      try {
         buffer = await response.arrayBuffer()
      } catch {
         if (options.signal?.aborted) {
            throw new SpeechAudioError('aborted', 'ElevenLabs request aborted')
         }
         throw new SpeechAudioError('transport', 'ElevenLabs transport failure')
      }
      return {
         audio: new Uint8Array(buffer),
         mimeType: this.mimeType,
      }
   }

   /**
    * Streams synthesized audio chunks as they arrive from ElevenLabs.
    * The HTTP request starts only when the caller begins iterating `chunks`.
    * Breaking out of the async iteration cancels the underlying stream reader.
    *
    * @param text - Non-empty text to synthesize.
    * @param options - Speech options and optional abort signal.
    * @returns MIME type and lazy async iterable of audio byte chunks.
    */
   stream(
      text: string,
      options: SpeechAudioRequestOptionsInterface,
   ): { mimeType: string; chunks: AsyncIterable<Uint8Array> } {
      const mimeType = this.mimeType
      const performRequest = this.performRequest.bind(this)
      const chunks: AsyncIterable<Uint8Array> = {
         async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
            const response = await performRequest(text, options, true)
            if (!response.body) {
               throw new SpeechAudioError('provider', 'ElevenLabs empty response body')
            }
            const reader = response.body.getReader()
            let finished = false
            try {
               while (true) {
                  let step: { done: boolean; value?: Uint8Array }
                  try {
                     step = await reader.read()
                  } catch {
                     if (options.signal?.aborted) {
                        throw new SpeechAudioError('aborted', 'ElevenLabs request aborted')
                     }
                     throw new SpeechAudioError('transport', 'ElevenLabs transport failure')
                  }
                  if (step.done) {
                     finished = true
                     return
                  }
                  if (step.value && step.value.byteLength > 0) {
                     yield step.value
                  }
               }
            } finally {
               if (!finished) {
                  try {
                     await reader.cancel()
                  } catch {
                     // Ignore cancellation errors during stream teardown.
                  }
               }
               try {
                  reader.releaseLock()
               } catch {
                  // Ignore lock release errors if already released.
               }
            }
         },
      }
      return { mimeType, chunks }
   }
}
