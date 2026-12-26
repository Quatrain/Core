/** Normalized failure categories for streaming speech-to-text providers. */
export type SpeechToTextErrorCode =
   | 'auth'
   | 'quota'
   | 'rate_limited'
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
    * Creates a normalized speech-to-text error.
    *
    * @param code - Normalized error category.
    * @param message - Safe human-readable message (defaults to `code`).
    */
   constructor(code: SpeechToTextErrorCode, message?: string) {
      super(message ?? code)
      this.name = 'SpeechToTextError'
      this.code = code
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

/** Lifecycle and transcript callbacks for a streaming speech-to-text session. */
export interface SpeechToTextEventsInterface {
   /** Called when the remote or local session is ready to accept audio. */
   onReady?: () => void
   /** Called with interim transcript updates; never called with an empty string. */
   onPartial?: (text: string) => void
   /** Called with the committed transcript of one utterance (may be empty). */
   onFinal?: (text: string) => void
   /** Called when a recoverable or fatal session error occurs. */
   onError?: (error: SpeechToTextError) => void
   /** Called exactly once when the session closes. */
   onClose?: () => void
}

/** Active streaming speech-to-text session. */
export interface SpeechToTextSessionInterface {
   /**
    * Streams a chunk of 16-bit little-endian mono PCM audio.
    * Throws {@link SpeechToTextError} with code `'closed'` if called after close.
    *
    * @param chunk - Raw 16-bit little-endian mono PCM bytes.
    */
   sendAudio(chunk: Uint8Array): void
   /** Signals the end of the current utterance when using manual commit mode. */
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
