import type { SpeechController } from './SpeechController'
import type { SpeechToTextEventsInterface } from './stt'

/** Options for {@link BargeIn}. */
export interface BargeInOptionsInterface {
   /** Invoked immediately after `controller.stop()` when user speech interrupts playback. */
   onBargeIn?: () => void
}

/**
 * Interrupts active {@link SpeechController} playback as soon as the user starts speaking,
 * either via local VAD (`onVoiceStart`) or the first non-empty partial transcript (`attach`).
 * Triggers at most once per utterance and re-arms on `onFinal`.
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
    * and `onFinal` re-arms barge-in for the next utterance.
    *
    * @param events - Original speech-to-text event callbacks.
    * @returns Wrapped event callbacks.
    */
   attach(events: SpeechToTextEventsInterface): SpeechToTextEventsInterface {
      return {
         ...events,
         onPartial: (text: string): void => {
            if (text.trim().length > 0) {
               this.interruptIfSpeaking()
            }
            events.onPartial?.(text)
         },
         onFinal: (text: string): void => {
            this.triggered = false
            events.onFinal?.(text)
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
