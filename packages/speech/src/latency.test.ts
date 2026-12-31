import { createLatencyTracker, withLatency } from './latency'
import type { SpeechToTextEventsInterface } from './stt'

describe('createLatencyTracker', () => {
   it('returns undefined metrics until the required marks exist', () => {
      let time = 100
      const tracker = createLatencyTracker(() => time)

      expect(tracker.snapshot()).toEqual({})

      tracker.markEndOfSpeech()
      expect(tracker.snapshot()).toEqual({})

      time = 250
      tracker.markPartial()
      expect(tracker.snapshot()).toEqual({
         firstPartialAt: 250,
         endOfSpeechToFirstPartialMs: 150,
      })

      time = 420
      tracker.markFinal()
      expect(tracker.snapshot()).toEqual({
         firstPartialAt: 250,
         endOfSpeechToFirstPartialMs: 150,
         endOfSpeechToFinalMs: 320,
      })
   })

   it('keeps only the first partial timestamp until reset', () => {
      let time = 1000
      const tracker = createLatencyTracker(() => time)

      tracker.markEndOfSpeech()
      time = 1120
      tracker.markPartial()
      time = 1300
      tracker.markPartial()
      time = 1450
      tracker.markFinal()

      expect(tracker.snapshot()).toEqual({
         firstPartialAt: 1120,
         endOfSpeechToFirstPartialMs: 120,
         endOfSpeechToFinalMs: 450,
      })

      tracker.reset()
      expect(tracker.snapshot()).toEqual({})

      time = 2000
      tracker.markEndOfSpeech()
      time = 2080
      tracker.markPartial()
      expect(tracker.snapshot()).toEqual({
         firstPartialAt: 2080,
         endOfSpeechToFirstPartialMs: 80,
      })
   })

   it('leaves deltas undefined when end of speech was not marked', () => {
      let time = 50
      const tracker = createLatencyTracker(() => time)

      tracker.markPartial()
      time = 90
      tracker.markFinal()

      expect(tracker.snapshot()).toEqual({
         firstPartialAt: 50,
      })
   })
})

describe('withLatency', () => {
   it('marks partial and final on the tracker before forwarding events', () => {
      let time = 10
      const tracker = createLatencyTracker(() => time)
      const calls: string[] = []
      const events: SpeechToTextEventsInterface = {
         onReady: () => calls.push('ready'),
         onPartial: (text) => {
            calls.push(`partial:${text}:${tracker.snapshot().firstPartialAt}`)
         },
         onFinal: (text) => {
            calls.push(`final:${text}:${tracker.snapshot().endOfSpeechToFinalMs}`)
         },
         onClose: () => calls.push('close'),
      }

      const wrapped = withLatency(events, tracker)
      tracker.markEndOfSpeech()
      wrapped.onReady?.()

      time = 60
      wrapped.onPartial?.('hello')
      time = 110
      wrapped.onPartial?.('hello world')
      time = 160
      wrapped.onFinal?.('hello world.')
      wrapped.onClose?.()

      expect(calls).toEqual([
         'ready',
         'partial:hello:60',
         'partial:hello world:60',
         'final:hello world.:150',
         'close',
      ])
      expect(tracker.snapshot()).toEqual({
         firstPartialAt: 60,
         endOfSpeechToFirstPartialMs: 50,
         endOfSpeechToFinalMs: 150,
      })
   })

   it('returns promises from wrapped async onPartial and onFinal callbacks', () => {
      let time = 10
      const tracker = createLatencyTracker(() => time)
      const partialPromise = Promise.resolve()
      const finalPromise = Promise.resolve()

      const wrapped = withLatency(
         {
            onPartial: () => partialPromise,
            onFinal: () => finalPromise,
         },
         tracker,
      )

      time = 25
      expect(wrapped.onPartial?.('hi')).toBe(partialPromise)
      time = 40
      expect(wrapped.onFinal?.('hi')).toBe(finalPromise)
      expect(tracker.snapshot().firstPartialAt).toBe(25)
   })
})
