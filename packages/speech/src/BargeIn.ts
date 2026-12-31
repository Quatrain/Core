import type { SpeechController } from './SpeechController'
import type { SpeechToTextError, SpeechToTextEventsInterface } from './stt'

/** Options for {@link BargeIn}. */
export interface BargeInOptionsInterface {
   /** Invoked immediately after `controller.stop()` when user speech interrupts playback. */
   onBargeIn?: () => void
}

/**
 * Interrupts active {@link SpeechController} playback as soon as the user starts speaking,
 * either via local VAD (`onVoiceStart`) or the first non-empty partial transcript (`attach`).
 * Triggers at most once per utterance and re-arms on `onFinal`, `onError`, `onClose`,
 * `onVoiceEnd()`, or an explicit `reset()`.
 */
export class BargeIn {
   private triggered = false
   private readonly onBargeIn?: () => void

   /**
    * Creates a barge-in coordinator bound to a speech controller.
    *
    * @param controller - Playback controller to interrupt when user speech is detected.
    * @param options - Optional barge-in lifecycle callbacks.
    */
   constructor(
      private readonly controller: SpeechController,
      options?: BargeInOptionsInterface,
   ) {
      this.onBargeIn = options?.onBargeIn
   }

   /**
    * Wraps speech-to-text events so the first non-empty `onPartial` interrupts active playback
    * and `onFinal`, `onError`, and `onClose` re-arm barge-in for the next utterance.
    *
    * @param events - Original speech-to-text event callbacks.
    * @returns Wrapped event callbacks.
    */
   attach(events: SpeechToTextEventsInterface): SpeechToTextEventsInterface {
      return {
         ...events,
         onPartial: (text: string): void | PromiseLike<void> => {
            if (text.trim().length > 0) {
               this.interruptIfSpeaking()
            }
            return events.onPartial?.(text)
         },
         onFinal: (text: string): void | PromiseLike<void> => {
            this.triggered = false
            return events.onFinal?.(text)
         },
         onError: (error: SpeechToTextError): void | PromiseLike<void> => {
            this.triggered = false
            return events.onError?.(error)
         },
         onClose: (): void | PromiseLike<void> => {
            this.triggered = false
            return events.onClose?.()
         },
      }
   }

   /**
    * Signals local voice activity detection (`speech-start`) to interrupt active playback
    * before the first remote partial transcript arrives.
    */
   onVoiceStart(): void {
      this.interruptIfSpeaking()
   }

   /**
    * Signals local voice activity end (`speech-end`) to re-arm barge-in for the next utterance.
    */
   onVoiceEnd(): void {
      this.triggered = false
   }

   /** Re-arms barge-in explicitly so the next utterance can interrupt playback. */
   reset(): void {
      this.triggered = false
   }

   /** Stops playback and invokes `onBargeIn` once per utterance while the controller is speaking. */
   private interruptIfSpeaking(): void {
      if (this.triggered || !this.controller.speaking) {
         return
      }
      this.triggered = true
      this.controller.stop()
      this.onBargeIn?.()
   }
}
