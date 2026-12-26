import {
   collectAudio,
   SpeechAudioError,
   supportsStreaming,
   type SpeechAudioErrorCode,
   type SpeechAudioProviderInterface,
   type SpeechAudioRequestOptionsInterface,
   type SpeechAudioResultInterface,
} from './audioProvider'

/**
 * Helper building an async iterable from an array of byte chunks.
 *
 * @param chunks - Chunks to yield in order.
 * @returns Async iterable yielding each chunk.
 */
async function* fromChunks(chunks: Uint8Array[]): AsyncIterable<Uint8Array> {
   for (const chunk of chunks) {
      yield chunk
   }
}

describe('SpeechAudioError', () => {
   it('stores every error code and defaults the message to the code', () => {
      const codes: SpeechAudioErrorCode[] = [
         'auth',
         'quota',
         'rate_limited',
         'input',
         'transport',
         'aborted',
         'provider',
      ]
      for (const code of codes) {
         const error = new SpeechAudioError(code)
         expect(error).toBeInstanceOf(Error)
         expect(error).toBeInstanceOf(SpeechAudioError)
         expect(error.name).toBe('SpeechAudioError')
         expect(error.code).toBe(code)
         expect(error.message).toBe(code)
      }
   })

   it('accepts an explicit fixed message', () => {
      const error = new SpeechAudioError('input', 'text is empty')
      expect(error.code).toBe('input')
      expect(error.message).toBe('text is empty')
   })
})

describe('supportsStreaming', () => {
   it('returns false when provider does not define stream', () => {
      const provider: SpeechAudioProviderInterface = {
         id: 'acme-static',
         async synthesize(
            _text: string,
            _options: SpeechAudioRequestOptionsInterface,
         ): Promise<SpeechAudioResultInterface> {
            return { audio: new Uint8Array([1, 2]), mimeType: 'audio/mpeg' }
         },
      }
      expect(supportsStreaming(provider)).toBe(false)
   })

   it('returns true and narrows the provider type when stream is defined', () => {
      const provider: SpeechAudioProviderInterface = {
         id: 'acme-streaming',
         async synthesize(): Promise<SpeechAudioResultInterface> {
            return { audio: new Uint8Array([1]), mimeType: 'audio/mpeg' }
         },
         stream() {
            return {
               mimeType: 'audio/mpeg',
               chunks: fromChunks([new Uint8Array([1, 2])]),
            }
         },
      }
      expect(supportsStreaming(provider)).toBe(true)
      if (supportsStreaming(provider)) {
         const result = provider.stream('Hello', { locale: 'en-US' })
         expect(result.mimeType).toBe('audio/mpeg')
      }
   })
})

describe('collectAudio', () => {
   it('returns an empty Uint8Array for an empty stream', async () => {
      const combined = await collectAudio(fromChunks([]))
      expect(combined).toBeInstanceOf(Uint8Array)
      expect(combined.byteLength).toBe(0)
   })

   it('concatenates multiple chunks in order', async () => {
      const combined = await collectAudio(
         fromChunks([
            new Uint8Array([1, 2]),
            new Uint8Array([]),
            new Uint8Array([3, 4, 5]),
            new Uint8Array([6]),
         ]),
      )
      expect(Array.from(combined)).toEqual([1, 2, 3, 4, 5, 6])
   })
})
