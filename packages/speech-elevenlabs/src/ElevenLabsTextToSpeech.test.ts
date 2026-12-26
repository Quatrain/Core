import {
   collectAudio,
   SpeechAudioError,
   supportsStreaming,
   type SpeechAudioErrorCode,
} from '@quatrain/speech'
import {
   ElevenLabsTextToSpeech,
   type ElevenLabsOutputFormat,
   type FetchLike,
} from './ElevenLabsTextToSpeech'

interface RecordedCallInterface {
   url: string
   init: RequestInit
}

/**
 * Normalizes a `HeadersInit` value into a plain lowercase-keyed record for assertions.
 *
 * @param headers - Request headers passed in `RequestInit`.
 * @returns Plain header record.
 */
function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
   const result: Record<string, string> = {}
   if (!headers) {
      return result
   }
   if (headers instanceof Headers) {
      headers.forEach((value, key) => {
         result[key.toLowerCase()] = value
      })
      return result
   }
   if (Array.isArray(headers)) {
      for (const [key, value] of headers) {
         result[key.toLowerCase()] = value
      }
      return result
   }
   for (const [key, value] of Object.entries(headers)) {
      result[key.toLowerCase()] = value
   }
   return result
}

/**
 * Creates a fake `fetchImpl` recording all calls and delegating to `handler`.
 *
 * @param handler - Response factory for each call.
 * @returns The `fetchImpl` function and recorded calls list.
 */
function createRecordingFetch(
   handler: (url: string, init: RequestInit) => Promise<Response> | Response,
): { fetchImpl: FetchLike; calls: RecordedCallInterface[] } {
   const calls: RecordedCallInterface[] = []
   const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init })
      return handler(url, init)
   }
   return { fetchImpl, calls }
}

/**
 * Asserts that a `SpeechAudioError` does not leak a sentinel string in any property.
 *
 * @param error - Caught error value.
 * @param sentinel - Secret sentinel string that must not appear.
 */
function expectNoLeak(error: SpeechAudioError, sentinel: string): void {
   expect(error.message).not.toContain(sentinel)
   expect(error.name).not.toContain(sentinel)
   expect(error.code).not.toContain(sentinel)
   expect('cause' in error).toBe(false)
   for (const value of Object.values(error)) {
      expect(String(value)).not.toContain(sentinel)
   }
}

describe('ElevenLabsTextToSpeech', () => {
   it('validates constructor options fail-fast with SpeechAudioError("input")', () => {
      const { fetchImpl } = createRecordingFetch(() => new Response(new Uint8Array([1]), { status: 200 }))

      const invalidCases: Array<() => ElevenLabsTextToSpeech> = [
         () => new ElevenLabsTextToSpeech({ apiKey: '', fetchImpl, voiceId: 'voice_acme' }),
         () => new ElevenLabsTextToSpeech({ apiKey: '   ', fetchImpl, voiceId: 'voice_acme' }),
         () => new ElevenLabsTextToSpeech({ apiKey: 'sk_acme', fetchImpl, voiceId: '' }),
         () => new ElevenLabsTextToSpeech({ apiKey: 'sk_acme', fetchImpl, voiceId: '   ' }),
         () =>
            new ElevenLabsTextToSpeech({
               apiKey: 'sk_acme',
               fetchImpl: undefined as never,
               voiceId: 'voice_acme',
            }),
         () =>
            new ElevenLabsTextToSpeech({
               apiKey: 'sk_acme',
               fetchImpl,
               voiceId: 'voice_acme',
               voiceSettings: { stability: -0.1 },
            }),
         () =>
            new ElevenLabsTextToSpeech({
               apiKey: 'sk_acme',
               fetchImpl,
               voiceId: 'voice_acme',
               voiceSettings: { stability: 1.01 },
            }),
         () =>
            new ElevenLabsTextToSpeech({
               apiKey: 'sk_acme',
               fetchImpl,
               voiceId: 'voice_acme',
               voiceSettings: { similarityBoost: Number.NaN },
            }),
         () =>
            new ElevenLabsTextToSpeech({
               apiKey: 'sk_acme',
               fetchImpl,
               voiceId: 'voice_acme',
               voiceSettings: { style: Number.POSITIVE_INFINITY },
            }),
      ]

      for (const build of invalidCases) {
         let caught: unknown
         try {
            build()
         } catch (error) {
            caught = error
         }
         expect(caught).toBeInstanceOf(SpeechAudioError)
         if (caught instanceof SpeechAudioError) {
            expect(caught.code).toBe('input')
         }
      }
   })

   it('exposes id "elevenlabs" and satisfies supportsStreaming', () => {
      const { fetchImpl } = createRecordingFetch(() => new Response(new Uint8Array([1]), { status: 200 }))
      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
      })
      expect(provider.id).toBe('elevenlabs')
      expect(supportsStreaming(provider)).toBe(true)
   })

   it('builds the expected URL, query, headers (key only in header), and returns audio bytes', async () => {
      const secretKey = 'sk_acme_server_secret_key'
      const audioBytes = new Uint8Array([10, 20, 30, 40])
      const { fetchImpl, calls } = createRecordingFetch(() => new Response(audioBytes, { status: 200 }))

      const provider = new ElevenLabsTextToSpeech({
         apiKey: secretKey,
         fetchImpl,
         voiceId: 'voice_default',
      })

      const result = await provider.synthesize('Hello from Acme.', { locale: 'en-US' })
      expect(calls).toHaveLength(1)
      expect(Array.from(result.audio)).toEqual([10, 20, 30, 40])
      expect(result.mimeType).toBe('audio/mpeg')

      const call = calls[0]
      expect(call.url).not.toContain(secretKey)
      const parsedUrl = new URL(call.url)
      expect(parsedUrl.origin).toBe('https://api.elevenlabs.io')
      expect(parsedUrl.pathname).toBe('/v1/text-to-speech/voice_default')
      expect(parsedUrl.searchParams.get('output_format')).toBe('mp3_44100_128')

      expect(call.init.method).toBe('POST')
      expect(normalizeHeaders(call.init.headers)).toEqual({
         'xi-api-key': secretKey,
         'content-type': 'application/json',
         accept: 'audio/mpeg',
      })

      const body = JSON.parse(String(call.init.body)) as Record<string, unknown>
      expect(body).toEqual({
         text: 'Hello from Acme.',
         model_id: 'eleven_flash_v2_5',
         language_code: 'en',
      })
   })

   it('maps voice override, locale language_code, speed in/out of range, and snake_case voice_settings', async () => {
      const { fetchImpl, calls } = createRecordingFetch(() => new Response(new Uint8Array([1]), { status: 200 }))
      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_default',
         modelId: 'eleven_multilingual_v2',
         baseUrl: 'https://tts.example.org/',
         voiceSettings: {
            stability: 0.4,
            similarityBoost: 0.85,
            style: 0.2,
            useSpeakerBoost: true,
         },
      })

      await provider.synthesize('Bonjour Acme.', {
         locale: 'fr-FR',
         voice: 'voice/custom id',
         rate: 1.15,
      })

      expect(calls).toHaveLength(1)
      const parsedUrl = new URL(calls[0].url)
      expect(parsedUrl.origin).toBe('https://tts.example.org')
      expect(parsedUrl.pathname).toBe('/v1/text-to-speech/voice%2Fcustom%20id')

      const body1 = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
      expect(body1).toEqual({
         text: 'Bonjour Acme.',
         model_id: 'eleven_multilingual_v2',
         language_code: 'fr',
         voice_settings: {
            stability: 0.4,
            similarity_boost: 0.85,
            style: 0.2,
            use_speaker_boost: true,
            speed: 1.15,
         },
      })

      // Out-of-range rates (< 0.7 or > 1.2) are omitted from voice_settings.
      const minimalProvider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_default',
      })
      await minimalProvider.synthesize('Too slow', { locale: 'en-US', rate: 0.69 })
      await minimalProvider.synthesize('Too fast', { locale: 'en-US', rate: 1.21 })
      await minimalProvider.synthesize('Boundary low', { locale: 'en-US', rate: 0.7 })
      await minimalProvider.synthesize('Boundary high', { locale: 'en-US', rate: 1.2 })

      const bodySlow = JSON.parse(String(calls[1].init.body)) as Record<string, unknown>
      const bodyFast = JSON.parse(String(calls[2].init.body)) as Record<string, unknown>
      const bodyLow = JSON.parse(String(calls[3].init.body)) as Record<string, unknown>
      const bodyHigh = JSON.parse(String(calls[4].init.body)) as Record<string, unknown>

      expect('voice_settings' in bodySlow).toBe(false)
      expect('voice_settings' in bodyFast).toBe(false)
      expect(bodyLow.voice_settings).toEqual({ speed: 0.7 })
      expect(bodyHigh.voice_settings).toEqual({ speed: 1.2 })
   })

   it('maps every supported outputFormat to the expected MIME type and Accept header', async () => {
      const cases: Array<[ElevenLabsOutputFormat, string]> = [
         ['mp3_44100_128', 'audio/mpeg'],
         ['mp3_22050_32', 'audio/mpeg'],
         ['pcm_16000', 'audio/L16;rate=16000;channels=1'],
         ['pcm_22050', 'audio/L16;rate=22050;channels=1'],
         ['pcm_24000', 'audio/L16;rate=24000;channels=1'],
         ['pcm_44100', 'audio/L16;rate=44100;channels=1'],
         ['ulaw_8000', 'audio/basic'],
      ]

      for (const [outputFormat, expectedMime] of cases) {
         const { fetchImpl, calls } = createRecordingFetch(() => new Response(new Uint8Array([7]), { status: 200 }))
         const provider = new ElevenLabsTextToSpeech({
            apiKey: 'sk_acme',
            fetchImpl,
            voiceId: 'voice_acme',
            outputFormat,
         })

         const result = await provider.synthesize('Acme test', { locale: 'en-US' })
         expect(result.mimeType).toBe(expectedMime)
         expect(new URL(calls[0].url).searchParams.get('output_format')).toBe(outputFormat)
         expect(normalizeHeaders(calls[0].init.headers).accept).toBe(expectedMime)

         const streamed = provider.stream('Acme test', { locale: 'en-US' })
         expect(streamed.mimeType).toBe(expectedMime)
      }
   })

   it('maps HTTP error statuses and quota_exceeded body without leaking response secrets', async () => {
      const sentinel = 'sk_SENTINEL_SECRET_BODY_VALUE'
      const cases: Array<{ status: number; body: string; expectedCode: SpeechAudioErrorCode }> = [
         { status: 401, body: JSON.stringify({ detail: { status: 'invalid_api_key', message: sentinel } }), expectedCode: 'auth' },
         { status: 403, body: JSON.stringify({ detail: { status: 'forbidden', message: sentinel } }), expectedCode: 'auth' },
         { status: 402, body: JSON.stringify({ detail: { status: 'payment_required', message: sentinel } }), expectedCode: 'quota' },
         { status: 401, body: JSON.stringify({ detail: { status: 'quota_exceeded', message: sentinel } }), expectedCode: 'quota' },
         { status: 429, body: JSON.stringify({ detail: { status: 'too_many_requests', message: sentinel } }), expectedCode: 'rate_limited' },
         { status: 400, body: JSON.stringify({ detail: { status: 'bad_request', message: sentinel } }), expectedCode: 'input' },
         { status: 422, body: JSON.stringify({ detail: { status: 'validation_error', message: sentinel } }), expectedCode: 'input' },
         { status: 500, body: `internal server failure ${sentinel}`, expectedCode: 'provider' },
         { status: 503, body: `upstream unavailable ${sentinel}`, expectedCode: 'provider' },
      ]

      for (const testCase of cases) {
         const { fetchImpl } = createRecordingFetch(
            () => new Response(testCase.body, { status: testCase.status }),
         )
         const provider = new ElevenLabsTextToSpeech({
            apiKey: 'sk_acme',
            fetchImpl,
            voiceId: 'voice_acme',
         })

         let caught: unknown
         try {
            await provider.synthesize('Hello', { locale: 'en-US' })
         } catch (error) {
            caught = error
         }
         expect(caught).toBeInstanceOf(SpeechAudioError)
         if (caught instanceof SpeechAudioError) {
            expect(caught.code).toBe(testCase.expectedCode)
            expect(caught.message).toBe(`ElevenLabs HTTP ${testCase.status}`)
            expectNoLeak(caught, sentinel)
         }
      }
   })

   it('maps fetch rejection to transport error without leaking fetch error text', async () => {
      const sentinel = 'sk_TRANSPORT_SECRET_42'
      const { fetchImpl } = createRecordingFetch(async () => {
         throw new Error(`socket hang up for ${sentinel}`)
      })
      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
      })

      let caught: unknown
      try {
         await provider.synthesize('Hello', { locale: 'en-US' })
      } catch (error) {
         caught = error
      }
      expect(caught).toBeInstanceOf(SpeechAudioError)
      if (caught instanceof SpeechAudioError) {
         expect(caught.code).toBe('transport')
         expect(caught.message).toBe('ElevenLabs transport failure')
         expectNoLeak(caught, sentinel)
      }
   })

   it('forwards signal and maps aborted requests to SpeechAudioError("aborted")', async () => {
      const controller = new AbortController()
      const { fetchImpl, calls } = createRecordingFetch(async (_url, init) => {
         expect(init.signal).toBe(controller.signal)
         controller.abort()
         throw new Error('AbortError with secret sk_ABORT_SENTINEL')
      })
      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
      })

      let caught: unknown
      try {
         await provider.synthesize('Hello', { locale: 'en-US', signal: controller.signal })
      } catch (error) {
         caught = error
      }
      expect(calls).toHaveLength(1)
      expect(caught).toBeInstanceOf(SpeechAudioError)
      if (caught instanceof SpeechAudioError) {
         expect(caught.code).toBe('aborted')
         expect(caught.message).toBe('ElevenLabs request aborted')
         expectNoLeak(caught, 'sk_ABORT_SENTINEL')
      }
   })

   it('rejects empty or whitespace-only text with input error without calling fetch', async () => {
      const { fetchImpl, calls } = createRecordingFetch(() => new Response(new Uint8Array([1]), { status: 200 }))
      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
      })

      for (const emptyText of ['', '   \n\t  ']) {
         let synthError: unknown
         try {
            await provider.synthesize(emptyText, { locale: 'en-US' })
         } catch (error) {
            synthError = error
         }
         expect(synthError).toBeInstanceOf(SpeechAudioError)
         if (synthError instanceof SpeechAudioError) {
            expect(synthError.code).toBe('input')
            expect(synthError.message).toBe('text is empty')
         }

         let streamError: unknown
         try {
            await collectAudio(provider.stream(emptyText, { locale: 'en-US' }).chunks)
         } catch (error) {
            streamError = error
         }
         expect(streamError).toBeInstanceOf(SpeechAudioError)
         if (streamError instanceof SpeechAudioError) {
            expect(streamError.code).toBe('input')
            expect(streamError.message).toBe('text is empty')
         }
      }
      expect(calls).toHaveLength(0)
   })

   it('streams chunks in order and starts the request only on first iteration', async () => {
      const { fetchImpl, calls } = createRecordingFetch(() => {
         const body = new ReadableStream<Uint8Array>({
            start(controller) {
               controller.enqueue(new Uint8Array([1, 2]))
               controller.enqueue(new Uint8Array([3, 4, 5]))
               controller.enqueue(new Uint8Array([6]))
               controller.close()
            },
         })
         return new Response(body, { status: 200 })
      })

      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
         outputFormat: 'pcm_16000',
      })

      const { mimeType, chunks } = provider.stream('Streamed widget reply.', { locale: 'en-US' })
      expect(mimeType).toBe('audio/L16;rate=16000;channels=1')
      // Request must not start before iteration begins.
      expect(calls).toHaveLength(0)

      const received: number[][] = []
      for await (const chunk of chunks) {
         received.push(Array.from(chunk))
      }

      expect(calls).toHaveLength(1)
      const parsedUrl = new URL(calls[0].url)
      expect(parsedUrl.pathname).toBe('/v1/text-to-speech/voice_acme/stream')
      expect(parsedUrl.searchParams.get('output_format')).toBe('pcm_16000')
      expect(received).toEqual([[1, 2], [3, 4, 5], [6]])
   })

   it('cancels the underlying reader when breaking early out of the stream loop', async () => {
      let cancelCalls = 0
      const { fetchImpl } = createRecordingFetch(() => {
         const body = new ReadableStream<Uint8Array>({
            start(controller) {
               controller.enqueue(new Uint8Array([1, 2]))
               controller.enqueue(new Uint8Array([3, 4]))
               controller.enqueue(new Uint8Array([5, 6]))
            },
            cancel() {
               cancelCalls += 1
            },
         })
         return new Response(body, { status: 200 })
      })

      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
      })

      const received: number[][] = []
      for await (const chunk of provider.stream('Stop early', { locale: 'en-US' }).chunks) {
         received.push(Array.from(chunk))
         break
      }

      expect(received).toEqual([[1, 2]])
      expect(cancelCalls).toBe(1)
   })

   it('throws SpeechAudioError("provider") when streaming response has no body', async () => {
      const { fetchImpl } = createRecordingFetch(() => new Response(null, { status: 200 }))
      const provider = new ElevenLabsTextToSpeech({
         apiKey: 'sk_acme',
         fetchImpl,
         voiceId: 'voice_acme',
      })

      let caught: unknown
      try {
         await collectAudio(provider.stream('No body', { locale: 'en-US' }).chunks)
      } catch (error) {
         caught = error
      }
      expect(caught).toBeInstanceOf(SpeechAudioError)
      if (caught instanceof SpeechAudioError) {
         expect(caught.code).toBe('provider')
      }
   })
})
