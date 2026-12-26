# @quatrain/speech-elevenlabs

Streaming speech-to-text adapter for [`@quatrain/speech`](../speech) backed by the ElevenLabs Scribe v2 Realtime WebSocket API.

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
