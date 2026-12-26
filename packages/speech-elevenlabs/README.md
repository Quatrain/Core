# @quatrain/speech-elevenlabs

ElevenLabs speech adapters for [`@quatrain/speech`](../speech): streaming speech-to-text (Scribe v2 Realtime WebSocket API) and server-side text-to-speech (REST API).

## Purpose

- Implements `SpeechToTextProviderInterface` (`id: 'elevenlabs'`) with zero runtime dependencies beyond `@quatrain/speech`.
- Injects WebSocket transport via `webSocketFactory`, so the same adapter works in Node/Bun servers (`ws`) and browsers (native `WebSocket`).
- Buffers audio chunks and manual `endUtterance()` commits sent before the socket opens, enforcing `maxBufferedBytes` (default `1_048_576`) on UTF-8 encoded frame bytes across queued frames and `socket.bufferedAmount` (including on flush at `open`), and flushes them in order on `open`.
- Filters empty `partial_transcript` keepalives and normalizes provider/transport failures into `SpeechToTextError` with fixed allow-listed messages without leaking credentials or raw server error text.

## Authentication: Server (`apiKey`) vs Browser (`token`)

Provide **exactly one** of `apiKey` or `token` (passing neither or both throws `SpeechToTextError('auth')`):

- **Server-side (`apiKey`)**: sent exclusively in the `xi-api-key` WebSocket upgrade header, never in the URL. Requires a Node/Bun WebSocket client such as `ws` that supports custom headers.
- **Browser-side (`token`)**: use a short-lived, single-use token minted by your backend (e.g. `https://api.example.org/acme/stt-token`). Passed as the `token` query parameter so the browser's native `WebSocket` can connect without exposing your API key.

## Usage

### Server (Node / Bun with `apiKey`)

```typescript
import WebSocket from 'ws'
import { ElevenLabsSpeechToText } from '@quatrain/speech-elevenlabs'

const provider = new ElevenLabsSpeechToText({
   apiKey: 'sk_acme_server_key',
   webSocketFactory: (url, headers) => new WebSocket(url, { headers }),
})

const session = provider.open(
   { locale: 'en-US', sampleRate: 16000, endOfUtterance: 'manual' },
   {
      onPartial: (text) => {
         // Interim transcript
         void text
      },
      onFinal: (text) => {
         // Committed utterance
         void text
      },
      onError: (error) => {
         // Normalized SpeechToTextError (error.code)
         void error
      },
   },
)

// Stream 16-bit little-endian mono PCM chunks:
// session.sendAudio(pcmChunk)
// session.endUtterance()
// session.close()
```

### Browser (single-use `token`)

```typescript
import { ElevenLabsSpeechToText } from '@quatrain/speech-elevenlabs'

async function openBrowserSession(tokenEndpoint: string) {
   const response = await fetch(tokenEndpoint, { method: 'POST' })
   const { token } = (await response.json()) as { token: string }

   const provider = new ElevenLabsSpeechToText({
      token,
      webSocketFactory: (url) => new WebSocket(url),
   })

   return provider.open(
      { locale: 'fr-FR', sampleRate: 16000, endOfUtterance: 'provider' },
      {
         onReady: () => {
            // Ready to stream microphone PCM frames
         },
         onFinal: (text) => {
            void text
         },
      },
   )
}
```

## Text to speech

`ElevenLabsTextToSpeech` implements `SpeechAudioProviderInterface` (`id: 'elevenlabs'`) for **server-side** synthesis and chunked streaming.

> **Server-side only:** never ship your ElevenLabs `apiKey` to a browser. Keep `ElevenLabsTextToSpeech` on your server and expose an application endpoint that browsers call (for example through `ApiSpeechSynthesizer` from `@quatrain/speech-api`).

### Options

| Option | Type | Default | Notes |
|---|---|---|---|
| `apiKey` | `string` | required | Sent exclusively in the `xi-api-key` header, never in the URL |
| `fetchImpl` | `FetchLike` | required | Injected `fetch` implementation `(url, init) => Promise<Response>` |
| `voiceId` | `string` | required | Default voice ID; overridden per call by `options.voice` when non-empty |
| `modelId` | `string` | `'eleven_flash_v2_5'` | ElevenLabs TTS model identifier |
| `baseUrl` | `string` | `'https://api.elevenlabs.io'` | REST API origin |
| `outputFormat` | `ElevenLabsOutputFormat` | `'mp3_44100_128'` | Output audio encoding |
| `voiceSettings` | `ElevenLabsVoiceSettingsInterface` | `undefined` | Optional `stability`, `similarityBoost`, `style` (each in `[0, 1]`), `useSpeakerBoost` |

`options.locale` maps its language subtag (`fr-FR` -> `fr`) to `language_code`. `options.rate` maps to `voice_settings.speed` only when within `[0.7, 1.2]`.

### Output formats & MIME types

| `outputFormat` | `mimeType` / `Accept` header |
|---|---|
| `mp3_44100_128`, `mp3_22050_32` | `audio/mpeg` |
| `pcm_16000` | `audio/L16;rate=16000;channels=1` |
| `pcm_22050` | `audio/L16;rate=22050;channels=1` |
| `pcm_24000` | `audio/L16;rate=24000;channels=1` |
| `pcm_44100` | `audio/L16;rate=44100;channels=1` |
| `ulaw_8000` | `audio/basic` |

### Latency notes

- **`eleven_flash_v2_5`** is the default low-latency model suited for conversational voice loops.
- **`stream()`** targets `/v1/text-to-speech/:voice/stream` lazily on first iteration so downstream players or relays can start playback on the first chunk instead of waiting for the entire utterance to finish synthesizing. Breaking out of the `for await` loop cancels the underlying stream reader.

## Voice loop example

Swapping the TTS provider on the server is a single constructor call because the endpoint depends only on `SpeechAudioProviderInterface`.

### Server endpoint

```typescript
import type { SpeechAudioProviderInterface, SpeechOptionsInterface } from '@quatrain/speech'
import { ElevenLabsTextToSpeech, encodeBase64 } from '@quatrain/speech-elevenlabs'

interface SpeakRequestInterface {
   text: string
   locale: string
   voice?: string
   rate?: number
}

interface SpeakResponseInterface {
   audioBase64: string
   mimeType: string
}

// Swapping the TTS provider is one constructor call.
const ttsProvider: SpeechAudioProviderInterface = new ElevenLabsTextToSpeech({
   apiKey: 'sk_acme_server_key',
   voiceId: 'voice_acme_default',
   fetchImpl: (url, init) => fetch(url, init),
})

export async function handle(
   request: SpeakRequestInterface,
   signal?: AbortSignal,
): Promise<SpeakResponseInterface> {
   const options: SpeechOptionsInterface & { signal?: AbortSignal } = {
      locale: request.locale,
      voice: request.voice,
      rate: request.rate,
      signal,
   }
   const { audio, mimeType } = await ttsProvider.synthesize(request.text, options)
   return {
      audioBase64: encodeBase64(audio),
      mimeType,
   }
}
```

### Browser voice loop

```typescript
import { BargeIn, SpeechController } from '@quatrain/speech'
import { ApiSpeechSynthesizer } from '@quatrain/speech-api'
import { ElevenLabsSpeechToText } from '@quatrain/speech-elevenlabs'

export function startAcmeVoiceLoop(
   sttToken: string,
   generateReply: (transcript: string) => Promise<string>,
) {
   const speech = new SpeechController([
      new ApiSpeechSynthesizer({ endpoint: 'https://api.example.org/acme/speak' }),
   ])
   const bargeIn = new BargeIn(speech)

   const stt = new ElevenLabsSpeechToText({
      token: sttToken,
      webSocketFactory: (url) => new WebSocket(url),
   })

   const session = stt.open(
      { locale: 'en-US', sampleRate: 16000, endOfUtterance: 'provider' },
      bargeIn.attach({
         onFinal: (transcript) => {
            if (!transcript.trim()) {
               return
            }
            void generateReply(transcript).then((replyText) =>
               speech.speak(replyText, { locale: 'en-US' }),
            )
         },
      }),
   )

   return {
      sendAudio(pcmChunk: Uint8Array): void {
         session.sendAudio(pcmChunk)
      },
      onVoiceStart(): void {
         bargeIn.onVoiceStart()
      },
      onVoiceEnd(): void {
         bargeIn.onVoiceEnd()
      },
      close(): void {
         speech.stop()
         session.close()
         bargeIn.reset()
      },
   }
}
```
