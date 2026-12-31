/**
 * Normalized failure categories for streaming speech-to-text providers.
 * `'backpressure'` indicates local buffer saturation in the adapter; `'rate_limited'` indicates upstream throttling only.
 */
export type SpeechToTextErrorCode =
   | 'auth'
   | 'quota'
   | 'rate_limited'
   | 'backpressure'
   | 'input'
   | 'transport'
   | 'closed'
   | 'provider'

/** Supported mono 16-bit PCM sample rates in Hz. */
export type SpeechToTextSampleRate = 8000 | 16000 | 22050 | 24000 | 44100 | 48000

/** Strategy for finalizing an utterance. */
export type SpeechToTextEndOfUtterance = 'manual' | 'provider'

/**
 * Typed error raised or emitted by a speech-to-text provider or session.
 * Messages must never include credentials or raw provider secrets.
 */
export class SpeechToTextError extends Error {
   /** Normalized error category. */
   readonly code: SpeechToTextErrorCode
   /**
    * Whether this error terminates the session.
    * A terminal error is always followed by exactly one `onClose` and the session is unusable;
    * after a non-terminal error the session stays open and usable.
    */
   readonly terminal: boolean

   /**
    * Creates a normalized speech-to-text error.
    *
    * @param code - Normalized error category.
    * @param message - Safe human-readable message (defaults to `code`).
    * @param options - Optional error flags (`terminal` defaults to `false`).
    */
   constructor(code: SpeechToTextErrorCode, message?: string, options?: { terminal?: boolean }) {
      super(message ?? code)
      this.name = 'SpeechToTextError'
      this.code = code
      this.terminal = options?.terminal ?? false
      Object.setPrototypeOf(this, new.target.prototype)
   }
}

/** Configuration passed when opening a streaming speech-to-text session. */
export interface SpeechToTextOptionsInterface {
   /** Optional BCP 47 locale hint, e.g. `en-US` or `fr-FR`. */
   locale?: string
   /** Input PCM sample rate in Hz. */
   sampleRate: SpeechToTextSampleRate
   /** Whether utterances are committed manually or by the provider's VAD. */
   endOfUtterance: SpeechToTextEndOfUtterance
}

/**
 * Lifecycle and transcript callbacks for a streaming speech-to-text session.
 * Callbacks may return a promise; adapters must contain both synchronous throws
 * and rejected promises returned by callbacks.
 */
export interface SpeechToTextEventsInterface {
   /** Called when the remote or local session is ready to accept audio. */
   onReady?: () => void | PromiseLike<void>
   /** Called with interim transcript updates; never called with an empty string. */
   onPartial?: (text: string) => void | PromiseLike<void>
   /** Called with the committed transcript of one utterance (may be empty). */
   onFinal?: (text: string) => void | PromiseLike<void>
   /** Called when a recoverable or fatal session error occurs. */
   onError?: (error: SpeechToTextError) => void | PromiseLike<void>
   /** Called exactly once when the session closes. */
   onClose?: () => void | PromiseLike<void>
}

/** Active streaming speech-to-text session. */
export interface SpeechToTextSessionInterface {
   /**
    * Streams a chunk of 16-bit little-endian mono PCM audio.
    * Throws {@link SpeechToTextError} with code `'closed'` if called after close.
    * Under backpressure, throws {@link SpeechToTextError} with code `'backpressure'` synchronously:
    * the chunk is not accepted (nothing queued, nothing sent, no state change), so retrying later
    * is safe. Never also emits `onError` for that case.
    *
    * @param chunk - Raw 16-bit little-endian mono PCM bytes.
    */
   sendAudio(chunk: Uint8Array): void
   /**
    * Signals the end of the current utterance when using manual commit mode.
    * Under backpressure, throws {@link SpeechToTextError} with code `'backpressure'` synchronously:
    * the commit is not accepted (nothing queued, nothing sent, no state change), so retrying later
    * is safe and a retried commit is sent exactly once. Never also emits `onError` for that case.
    */
   endUtterance(): void
   /**
    * Aborts and closes the session; idempotent across repeated calls.
    * Discards any queued audio and suppresses all further events (`onReady`, `onPartial`,
    * `onFinal`, `onError`) except a single `onClose`.
    */
   close(): void
}

/** Streaming speech-to-text provider contract. */
export interface SpeechToTextProviderInterface {
   /** Stable provider identifier, e.g. `elevenlabs`. */
   readonly id: string
   /**
    * Opens a new streaming transcription session.
    *
    * @param options - Audio format and utterance commit options.
    * @param events - Lifecycle and transcript callbacks.
    * @returns The active transcription session.
    */
   open(options: SpeechToTextOptionsInterface, events: SpeechToTextEventsInterface): SpeechToTextSessionInterface
}
