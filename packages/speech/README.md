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
| `@quatrain/speech-elevenlabs` | server / browser | ElevenLabs Scribe v2 Realtime streaming STT |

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

- **Contract** (`SpeechToTextProviderInterface`, `SpeechToTextSessionInterface`, `SpeechToTextEventsInterface`, `SpeechToTextOptionsInterface`, `SpeechToTextError`):
  - Streams 16-bit little-endian mono PCM chunks, distinguishes interim (`onPartial`) from committed (`onFinal`) transcripts, and supports `manual` or `provider` end-of-utterance detection.
  - Normalizes errors into `auth | quota | rate_limited | backpressure | input | transport | closed | provider`, where `'backpressure'` denotes local buffer saturation in the adapter and `'rate_limited'` denotes upstream throttling only.
  - Each `SpeechToTextError` carries `readonly terminal: boolean` (default `false`): a terminal error is always followed by exactly one `onClose` and leaves the session unusable; after a non-terminal error the session stays open and usable.
  - Under local backpressure, `sendAudio()` and `endUtterance()` throw `SpeechToTextError('backpressure')` synchronously without accepting the chunk or commit (nothing queued, nothing sent, no state change, and no `onError` emitted), so retrying later is safe and a retried commit is sent exactly once.
  - Event callbacks in `SpeechToTextEventsInterface` may return `void | PromiseLike<void>`; adapters contain both synchronous throws and rejected promises, and `BargeIn.attach()` / `withLatency()` return the wrapped callback result so rejections remain contained.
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
