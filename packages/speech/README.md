# @quatrain/speech

Model-agnostic, local-first speech synthesis for Quatrain applications.

## Purpose

- One contract (`SpeechSynthesizerInterface`) for every speech backend: on-device voices, native bridges, cloud models behind an HTTP endpoint.
- `SpeechController` speaks a text with the first available synthesizer of a preference list, **sentence by sentence**: the next sentence is prepared while the current one plays, so audio starts after the first sentence only.
- Automatic fallback when the preferred synthesizer fails before any audio, `stop()` / interruption, normalized events (`onStart`, `onEnd` with `completed | interrupted | failed`) for latency and engagement metrics.
- Options: `locale`, `voice`, `style`, `rate`, `pitch` (adapters ignore what they cannot honour).

## Adapters

| Package | Runs in | Backend |
|---|---|---|
| `@quatrain/speech-browser` | browser | Web Speech API (on-device, no network) |
| `@quatrain/speech-api` | browser | any endpoint returning audio (cloud models) |
| `@quatrain/speech-elevenlabs` | server / browser | ElevenLabs Scribe v2 Realtime streaming STT & server-side TTS |

## HOWTO

```typescript
import { SpeechController } from '@quatrain/speech'
import { BrowserSpeechSynthesizer } from '@quatrain/speech-browser'
import { ApiSpeechSynthesizer } from '@quatrain/speech-api'

const local = new BrowserSpeechSynthesizer()
const cloud = new ApiSpeechSynthesizer({ endpoint: '/api/speak' })

// "fast" mode: device voice first, cloud as fallback
const speech = new SpeechController([local, cloud])

await speech.speak('Your report is ready. It covers the last seven days.', { locale: 'en-US', rate: 1 }, {
   onStart: (synthesizerId) => console.log('audio started with', synthesizerId),
   onEnd: (reason) => console.log('ended:', reason),
})

speech.stop() // interrupt
```

## Speech to text

`@quatrain/speech` also defines a provider-agnostic streaming speech-to-text contract and pure building blocks for voice interfaces:

- **Contract** (`SpeechToTextProviderInterface`, `SpeechToTextSessionInterface`, `SpeechToTextEventsInterface`, `SpeechToTextOptionsInterface`, `SpeechToTextError`): streams 16-bit little-endian mono PCM chunks, distinguishes interim (`onPartial`) from committed (`onFinal`) transcripts, supports `manual` or `provider` end-of-utterance detection, and normalizes errors into `auth | quota | rate_limited | input | transport | closed | provider`.
- **Latency tracking** (`createLatencyTracker`, `withLatency`): measures `endOfSpeechToFirstPartialMs`, `endOfSpeechToFinalMs`, and `firstPartialAt` per utterance without coupling to any provider.
- **Voice activity detection** (`EnergyVoiceActivityDetector`, `pcm16ToFloat32`, `float32ToPcm16`): pure, DOM-free RMS detector emitting `'speech-start'` and `'speech-end'` transitions, paired with clamped little-endian PCM16 conversion helpers.
- **Barge-in** (`BargeIn`): wraps STT events and accepts local VAD `speech-start` / `speech-end` signals to stop an active `SpeechController` once per utterance (re-armed on `onFinal`, `onError`, `onClose`, `onVoiceEnd()`, or `reset()`).

### Barge-in & latency example

```typescript
import {
   BargeIn,
   createLatencyTracker,
   EnergyVoiceActivityDetector,
   float32ToPcm16,
   SpeechController,
   withLatency,
   type SpeechToTextProviderInterface,
} from '@quatrain/speech'

function startVoiceLoop(provider: SpeechToTextProviderInterface, speech: SpeechController) {
   const vad = new EnergyVoiceActivityDetector({ threshold: 0.02, minSpeechFrames: 2, hangoverFrames: 8 })
   const latency = createLatencyTracker()
   const bargeIn = new BargeIn(speech, {
      onBargeIn: () => {
         // Record interruption metric or update UI state
      },
   })

   const events = withLatency(
      bargeIn.attach({
         onPartial: (text) => {
            // Render interim transcript
            void text
         },
         onFinal: (text) => {
            const metrics = latency.snapshot()
            latency.reset()
            void text
            void metrics
         },
      }),
      latency,
   )

   const session = provider.open({ locale: 'en-US', sampleRate: 16000, endOfUtterance: 'manual' }, events)

   return {
      pushFrame(frame: Float32Array): void {
         const transition = vad.process(frame)
         if (transition === 'speech-start') {
            bargeIn.onVoiceStart()
         } else if (transition === 'speech-end') {
            bargeIn.onVoiceEnd()
            latency.markEndOfSpeech()
            session.endUtterance()
         }
         session.sendAudio(float32ToPcm16(frame))
      },
      close(): void {
         session.close()
         vad.reset()
         bargeIn.reset()
      },
   }
}
```

## Server-side audio providers

When synthesis runs on a server (for example behind an HTTP endpoint consumed by `@quatrain/speech-api`), adapters implement `SpeechAudioProviderInterface`:

- **Contract** (`SpeechAudioProviderInterface`, `SpeechAudioRequestOptionsInterface`, `SpeechAudioResultInterface`, `SpeechAudioError`): accepts `text` and `SpeechOptionsInterface` plus an optional `signal?: AbortSignal`, returns `{ audio: Uint8Array; mimeType: string }`, and normalizes failures into `auth | quota | rate_limited | input | transport | aborted | provider` with fixed messages only. Empty or whitespace-only text rejects with `SpeechAudioError('input', 'text is empty')`.
- **Streaming detection** (`supportsStreaming`): type guard checking whether a provider implements the optional `stream(text, options)` method returning `{ mimeType, chunks: AsyncIterable<Uint8Array> }`.
- **Chunk aggregation** (`collectAudio`): concatenates an `AsyncIterable<Uint8Array>` into a single `Uint8Array`.
- **Cancellation (`AbortSignal`)**: pass `controller.signal` in `options.signal` to abort an in-flight `synthesize()` or `stream()` request (adapters reject with `SpeechAudioError('aborted')`).

```typescript
import {
   collectAudio,
   supportsStreaming,
   type SpeechAudioProviderInterface,
   type SpeechAudioResultInterface,
} from '@quatrain/speech'

async function renderSpeech(
   provider: SpeechAudioProviderInterface,
   text: string,
   timeoutMs: number,
): Promise<SpeechAudioResultInterface> {
   const controller = new AbortController()
   const timer = setTimeout(() => controller.abort(), timeoutMs)
   try {
      if (supportsStreaming(provider)) {
         const { mimeType, chunks } = provider.stream(text, {
            locale: 'en-US',
            signal: controller.signal,
         })
         const audio = await collectAudio(chunks)
         return { audio, mimeType }
      }
      return await provider.synthesize(text, {
         locale: 'en-US',
         signal: controller.signal,
      })
   } finally {
      clearTimeout(timer)
   }
}
```
