import type { SpeechOptionsInterface } from './types'

/** Normalized failure categories for server-side speech audio providers. */
export type SpeechAudioErrorCode =
   | 'auth'
   | 'quota'
   | 'rate_limited'
   | 'input'
   | 'transport'
   | 'aborted'
   | 'provider'

/**
 * Typed error raised by a server-side speech audio provider.
 * Messages must be fixed and must never include credentials, raw provider response bodies, or transport error text.
 */
export class SpeechAudioError extends Error {
   /** Normalized error category. */
   readonly code: SpeechAudioErrorCode

   /**
    * Creates a normalized speech audio error.
    *
    * @param code - Normalized error category.
    * @param message - Fixed, safe human-readable message (defaults to `code`).
    */
   constructor(code: SpeechAudioErrorCode, message?: string) {
      super(message ?? code)
      this.name = 'SpeechAudioError'
      this.code = code
      Object.setPrototypeOf(this, new.target.prototype)
   }
}

/** Synthesized audio bytes paired with their MIME type. */
export interface SpeechAudioResultInterface {
   /** Raw encoded audio bytes. */
   audio: Uint8Array
   /** MIME type of `audio`, e.g. `audio/mpeg` or `audio/L16;rate=16000;channels=1`. */
   mimeType: string
}

/** Request options for a server-side speech audio provider, adding optional cancellation. */
export interface SpeechAudioRequestOptionsInterface extends SpeechOptionsInterface {
   /** Optional abort signal cancelling the synthesis or stream request. */
   signal?: AbortSignal
}

/** Server-side speech audio provider contract (e.g. cloud text-to-speech APIs). */
export interface SpeechAudioProviderInterface {
   /** Stable provider identifier, e.g. `elevenlabs`. */
   readonly id: string
   /**
    * Synthesizes `text` into a complete audio buffer.
    * Adapters reject with {@link SpeechAudioError} (`'input'`, `'text is empty'`) when `text` is empty or whitespace-only.
    *
    * @param text - Non-empty text to synthesize.
    * @param options - Speech options and optional abort signal.
    * @returns Synthesized audio bytes and MIME type.
    */
   synthesize(text: string, options: SpeechAudioRequestOptionsInterface): Promise<SpeechAudioResultInterface>
   /**
    * Optional chunked output; yields audio chunks of `mimeType` as they arrive.
    * Adapters reject during iteration with {@link SpeechAudioError} (`'input'`, `'text is empty'`) when `text` is empty or whitespace-only.
    *
    * @param text - Non-empty text to synthesize.
    * @param options - Speech options and optional abort signal.
    * @returns MIME type and async iterable of audio byte chunks.
    */
   stream?(
      text: string,
      options: SpeechAudioRequestOptionsInterface,
   ): { mimeType: string; chunks: AsyncIterable<Uint8Array> }
}

/**
 * Type guard checking whether a speech audio provider implements chunked streaming.
 *
 * @param p - Speech audio provider to inspect.
 * @returns `true` when `p.stream` is a function.
 */
export function supportsStreaming(
   p: SpeechAudioProviderInterface,
): p is SpeechAudioProviderInterface & Required<Pick<SpeechAudioProviderInterface, 'stream'>> {
   return typeof p.stream === 'function'
}

/**
 * Concatenates all chunks from an async iterable of audio bytes into a single `Uint8Array`.
 *
 * @param chunks - Async iterable yielding audio byte chunks.
 * @returns Concatenated audio bytes.
 */
export async function collectAudio(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
   const parts: Uint8Array[] = []
   let totalLength = 0
   for await (const chunk of chunks) {
      parts.push(chunk)
      totalLength += chunk.byteLength
   }
   const result = new Uint8Array(totalLength)
   let offset = 0
   for (const part of parts) {
      result.set(part, offset)
      offset += part.byteLength
   }
   return result
}
