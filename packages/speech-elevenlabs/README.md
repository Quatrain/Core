# @quatrain/speech-elevenlabs

Streaming speech-to-text adapter for [`@quatrain/speech`](../speech) backed by the ElevenLabs Scribe v2 Realtime WebSocket API.

## Purpose

- Implements `SpeechToTextProviderInterface` (`id: 'elevenlabs'`) with zero runtime dependencies beyond `@quatrain/speech`.
- Injects WebSocket transport via `webSocketFactory`, so the same adapter works in Node/Bun servers (`ws`) and browsers (native `WebSocket`). Custom transports implementing `WebSocketLike` **must** expose `readonly bufferedAmount: number` (if missing or not a finite number ≥ 0 once opened, the adapter fails closed with `'backpressure'`).
- Buffers audio chunks and manual `endUtterance()` commits sent before the socket opens, checking the exact encoded frame size before Base64/JSON encoding against `maxBufferedBytes` (default `1_048_576`) across queued frames and `socket.bufferedAmount`.
- Distinguishes local `'backpressure'` from upstream `'rate_limited'`: local saturation in `sendAudio()` or `endUtterance()` throws a non-terminal `SpeechToTextError('backpressure')` synchronously without queuing, sending, or emitting `onError` (safe to retry once drained, sending a retried commit exactly once); flush-at-open overflow emits a terminal `SpeechToTextError('backpressure', ..., { terminal: true })` followed by one `onClose`.
- Filters empty `partial_transcript` keepalives, contains both synchronous throws and rejected promises from async event callbacks, and normalizes provider/transport failures into `SpeechToTextError` with fixed allow-listed messages and accurate `terminal` flags without leaking credentials or raw server error text.

## Authentication: Server (`apiKey`) vs Browser (`token`)

Provide **exactly one** of `apiKey` or `token` (passing neither or both throws `SpeechToTextError('auth')`):

- **Server-side (`apiKey`)**: sent exclusively in the `xi-api-key` WebSocket upgrade header, never in the URL. Reusable across any number of `open()` sessions. Requires a Node/Bun WebSocket client such as `ws` that supports custom headers.
- **Browser-side (`token`)**: use a short-lived, single-use token minted by your backend (e.g. `https://api.example.org/acme/stt-token`). Passed as the `token` query parameter so the browser's native `WebSocket` can connect without exposing your API key. A provider configured with `token` can open **one** session only; a second `open()` throws `SpeechToTextError('auth', 'ElevenLabs token already used')` synchronously without calling `webSocketFactory` — create a new `ElevenLabsSpeechToText` instance per token.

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
