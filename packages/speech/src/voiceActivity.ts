/** State transition emitted by a voice activity detector on a single audio frame. */
export type VoiceActivityEvent = 'speech-start' | 'speech-end' | null

/** Configuration for {@link EnergyVoiceActivityDetector}. */
export interface EnergyVoiceActivityOptionsInterface {
   /** RMS energy threshold on normalized `[-1, 1]` samples (defaults to `0.02`). */
   threshold?: number
   /** Consecutive frames above `threshold` required to start speech (defaults to `2`). */
   minSpeechFrames?: number
   /** Consecutive frames at or below `threshold` required to end speech (defaults to `8`). */
   hangoverFrames?: number
}

/**
 * Computes the root-mean-square amplitude of a normalized audio frame.
 *
 * @param frame - Audio samples in `[-1, 1]`.
 * @returns RMS amplitude (`0` for empty frames).
 */
function computeRms(frame: Float32Array): number {
   if (frame.length === 0) {
      return 0
   }
   let sumSquares = 0
   for (let index = 0; index < frame.length; index++) {
      const sample = frame[index]
      sumSquares += sample * sample
   }
   return Math.sqrt(sumSquares / frame.length)
}

/**
 * Pure, DOM-free energy-based voice activity detector using RMS framing with
 * start debouncing and hangover tail detection.
 */
export class EnergyVoiceActivityDetector {
   private readonly threshold: number
   private readonly minSpeechFrames: number
   private readonly hangoverFrames: number
   private speaking = false
   private speechFrames = 0
   private silenceFrames = 0

   /**
    * Creates an energy-based voice activity detector.
    * Throws {@link RangeError} if `threshold` is outside `(0, 1]` or either frame count is not a positive integer.
    *
    * @param options - Optional threshold and frame-count tuning parameters.
    */
   constructor(options?: EnergyVoiceActivityOptionsInterface) {
      const threshold = options?.threshold ?? 0.02
      const minSpeechFrames = options?.minSpeechFrames ?? 2
      const hangoverFrames = options?.hangoverFrames ?? 8
      if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
         throw new RangeError('threshold must be a finite number in (0, 1]')
      }
      if (!Number.isInteger(minSpeechFrames) || minSpeechFrames <= 0) {
         throw new RangeError('minSpeechFrames must be a positive integer')
      }
      if (!Number.isInteger(hangoverFrames) || hangoverFrames <= 0) {
         throw new RangeError('hangoverFrames must be a positive integer')
      }
      this.threshold = threshold
      this.minSpeechFrames = minSpeechFrames
      this.hangoverFrames = hangoverFrames
   }

   /**
    * Processes one normalized mono audio frame and reports any speech boundary transition.
    *
    * @param frame - Audio samples in `[-1, 1]`.
    * @returns `'speech-start'`, `'speech-end'`, or `null` when state is unchanged.
    */
   process(frame: Float32Array): VoiceActivityEvent {
      const aboveThreshold = computeRms(frame) > this.threshold
      if (!this.speaking) {
         if (aboveThreshold) {
            this.speechFrames += 1
            if (this.speechFrames >= this.minSpeechFrames) {
               this.speaking = true
               this.silenceFrames = 0
               return 'speech-start'
            }
         } else {
            this.speechFrames = 0
         }
         return null
      }

      if (aboveThreshold) {
         this.silenceFrames = 0
         return null
      }

      this.silenceFrames += 1
      if (this.silenceFrames >= this.hangoverFrames) {
         this.speaking = false
         this.speechFrames = 0
         this.silenceFrames = 0
         return 'speech-end'
      }
      return null
   }

   /** Resets internal speaking state and frame counters. */
   reset(): void {
      this.speaking = false
      this.speechFrames = 0
      this.silenceFrames = 0
   }
}

/**
 * Decodes 16-bit signed little-endian PCM bytes into normalized Float32 samples in `[-1, 1]`.
 *
 * @param chunk - Raw little-endian PCM16 bytes.
 * @returns Normalized Float32 audio samples.
 */
export function pcm16ToFloat32(chunk: Uint8Array): Float32Array {
   const sampleCount = Math.floor(chunk.byteLength / 2)
   const output = new Float32Array(sampleCount)
   const view = new DataView(chunk.buffer, chunk.byteOffset, sampleCount * 2)
   for (let index = 0; index < sampleCount; index++) {
      const int16 = view.getInt16(index * 2, true)
      output[index] = int16 < 0 ? int16 / 32768 : int16 / 32767
   }
   return output
}

/**
 * Encodes normalized Float32 audio samples into clamped 16-bit signed little-endian PCM bytes.
 *
 * @param frame - Audio samples (values outside `[-1, 1]` are clamped).
 * @returns Little-endian PCM16 byte buffer.
 */
export function float32ToPcm16(frame: Float32Array): Uint8Array {
   const output = new Uint8Array(frame.length * 2)
   const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
   for (let index = 0; index < frame.length; index++) {
      const raw = frame[index]
      const clamped = Number.isNaN(raw) ? 0 : Math.max(-1, Math.min(1, raw))
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
      view.setInt16(index * 2, int16, true)
   }
   return output
}
