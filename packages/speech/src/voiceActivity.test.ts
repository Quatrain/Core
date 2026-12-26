import { EnergyVoiceActivityDetector, float32ToPcm16, pcm16ToFloat32 } from './voiceActivity'

/**
 * Builds a constant-amplitude frame.
 *
 * @param value - Sample value in `[-1, 1]`.
 * @param length - Number of samples.
 * @returns Constant frame whose RMS equals `Math.abs(value)`.
 */
function constantFrame(value: number, length = 160): Float32Array {
   const frame = new Float32Array(length)
   frame.fill(value)
   return frame
}

describe('EnergyVoiceActivityDetector', () => {
   it('emits speech-start after minSpeechFrames consecutive loud frames and speech-end after hangoverFrames quiet frames', () => {
      const detector = new EnergyVoiceActivityDetector({
         threshold: 0.02,
         minSpeechFrames: 2,
         hangoverFrames: 3,
      })
      const quiet = constantFrame(0.005)
      const loud = constantFrame(0.1)

      expect(detector.process(quiet)).toBeNull()
      // Single loud frame followed by quiet does not start speech.
      expect(detector.process(loud)).toBeNull()
      expect(detector.process(quiet)).toBeNull()

      // Two consecutive loud frames trigger speech-start.
      expect(detector.process(loud)).toBeNull()
      expect(detector.process(loud)).toBe('speech-start')
      expect(detector.process(loud)).toBeNull()

      // Short silence shorter than hangoverFrames does not end speech.
      expect(detector.process(quiet)).toBeNull()
      expect(detector.process(quiet)).toBeNull()
      expect(detector.process(loud)).toBeNull()

      // Three consecutive quiet frames trigger speech-end.
      expect(detector.process(quiet)).toBeNull()
      expect(detector.process(quiet)).toBeNull()
      expect(detector.process(quiet)).toBe('speech-end')
      expect(detector.process(quiet)).toBeNull()
   })

   it('uses defaults (threshold 0.02, minSpeechFrames 2, hangoverFrames 8)', () => {
      const detector = new EnergyVoiceActivityDetector()
      const quiet = constantFrame(0.01)
      const loud = constantFrame(0.05)

      expect(detector.process(loud)).toBeNull()
      expect(detector.process(loud)).toBe('speech-start')

      for (let index = 0; index < 7; index++) {
         expect(detector.process(quiet)).toBeNull()
      }
      expect(detector.process(quiet)).toBe('speech-end')
   })

   it('treats empty frames as silence', () => {
      const detector = new EnergyVoiceActivityDetector({ minSpeechFrames: 1, hangoverFrames: 1 })
      expect(detector.process(new Float32Array(0))).toBeNull()
      expect(detector.process(constantFrame(0.1))).toBe('speech-start')
      expect(detector.process(new Float32Array(0))).toBe('speech-end')
   })

   it('validates threshold and frame count options at construction', () => {
      for (const threshold of [0, -0.05, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
         expect(() => new EnergyVoiceActivityDetector({ threshold })).toThrow(RangeError)
      }
      expect(() => new EnergyVoiceActivityDetector({ threshold: 1 })).not.toThrow()

      for (const minSpeechFrames of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
         expect(() => new EnergyVoiceActivityDetector({ minSpeechFrames })).toThrow(RangeError)
      }

      for (const hangoverFrames of [0, -2, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
         expect(() => new EnergyVoiceActivityDetector({ hangoverFrames })).toThrow(RangeError)
      }
   })
})

describe('PCM16 / Float32 conversions', () => {
   it('encodes float32 samples to clamped little-endian PCM16', () => {
      const pcm = float32ToPcm16(new Float32Array([-1.5, -1, 0, 1, 1.5]))
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)

      expect(pcm.byteLength).toBe(10)
      expect(view.getInt16(0, true)).toBe(-32768)
      expect(view.getInt16(2, true)).toBe(-32768)
      expect(view.getInt16(4, true)).toBe(0)
      expect(view.getInt16(6, true)).toBe(32767)
      expect(view.getInt16(8, true)).toBe(32767)
   })

   it('decodes little-endian PCM16 to float32 in [-1, 1] including sliced views', () => {
      const backing = new Uint8Array([0xaa, 0xbb, 0x00, 0x80, 0x00, 0x00, 0xff, 0x7f, 0xcc])
      const slice = backing.subarray(2, 8)
      const samples = pcm16ToFloat32(slice)

      expect(samples.length).toBe(3)
      expect(samples[0]).toBe(-1)
      expect(samples[1]).toBe(0)
      expect(samples[2]).toBe(1)
   })

   it('round-trips mid-range values within 16-bit quantization tolerance', () => {
      const original = new Float32Array([-0.75, -0.25, 0.25, 0.75])
      const roundTripped = pcm16ToFloat32(float32ToPcm16(original))

      for (let index = 0; index < original.length; index++) {
         expect(Math.abs(roundTripped[index] - original[index])).toBeLessThan(1 / 16384)
      }
   })
})
