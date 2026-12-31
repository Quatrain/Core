import type { SpeechToTextEventsInterface } from './stt'

/** Point-in-time speech-to-text latency measurements for the current utterance. */
export interface LatencySnapshotInterface {
   /** Milliseconds elapsed between end-of-speech and the first partial transcript. */
   endOfSpeechToFirstPartialMs?: number
   /** Milliseconds elapsed between end-of-speech and the final committed transcript. */
   endOfSpeechToFinalMs?: number
   /** Timestamp of the first partial transcript received since the last reset. */
   firstPartialAt?: number
}

/** Utterance-scoped latency tracker for streaming speech-to-text. */
export interface LatencyTrackerInterface {
   /** Records the moment the speaker stopped talking. */
   markEndOfSpeech(): void
   /** Records the first partial transcript timestamp since the last reset. */
   markPartial(): void
   /** Records the final committed transcript timestamp. */
   markFinal(): void
   /** Clears all recorded timestamps for the next utterance. */
   reset(): void
   /**
    * Computes the current latency snapshot.
    * Values remain `undefined` until their required marks exist.
    *
    * @returns Current latency metrics.
    */
   snapshot(): LatencySnapshotInterface
}

/**
 * Creates an utterance-scoped latency tracker for streaming speech-to-text.
 * Only the first partial after a reset is recorded.
 *
 * @param now - Clock function returning milliseconds (defaults to `Date.now`).
 * @returns The latency tracker.
 */
export function createLatencyTracker(now: () => number = Date.now): LatencyTrackerInterface {
   let endOfSpeechAt: number | undefined
   let firstPartialAt: number | undefined
   let finalAt: number | undefined

   return {
      markEndOfSpeech(): void {
         endOfSpeechAt = now()
      },
      markPartial(): void {
         if (firstPartialAt === undefined) {
            firstPartialAt = now()
         }
      },
      markFinal(): void {
         finalAt = now()
      },
      reset(): void {
         endOfSpeechAt = undefined
         firstPartialAt = undefined
         finalAt = undefined
      },
      snapshot(): LatencySnapshotInterface {
         const result: LatencySnapshotInterface = {}
         if (firstPartialAt !== undefined) {
            result.firstPartialAt = firstPartialAt
         }
         if (endOfSpeechAt !== undefined && firstPartialAt !== undefined) {
            result.endOfSpeechToFirstPartialMs = firstPartialAt - endOfSpeechAt
         }
         if (endOfSpeechAt !== undefined && finalAt !== undefined) {
            result.endOfSpeechToFinalMs = finalAt - endOfSpeechAt
         }
         return result
      },
   }
}

/**
 * Wraps speech-to-text event callbacks so `onPartial` and `onFinal` automatically
 * mark the tracker before delegating to the original handlers.
 *
 * @param events - Original session event handlers.
 * @param tracker - Latency tracker to update.
 * @returns Wrapped event handlers.
 */
export function withLatency(
   events: SpeechToTextEventsInterface,
   tracker: LatencyTrackerInterface,
): SpeechToTextEventsInterface {
   return {
      ...events,
      onPartial(text: string): void | PromiseLike<void> {
         tracker.markPartial()
         return events.onPartial?.(text)
      },
      onFinal(text: string): void | PromiseLike<void> {
         tracker.markFinal()
         return events.onFinal?.(text)
      },
   }
}
