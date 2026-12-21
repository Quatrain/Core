import { BargeIn } from './BargeIn'
import { SpeechController } from './SpeechController'
import type { SpeechEndReason, SpeechSynthesizerInterface } from './types'

/** Lets pending promise callbacks run. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Builds a fake synthesizer whose utterances stay open until cancelled or finished.
 *
 * @returns The synthesizer and a handle to finish the latest utterance.
 */
function controllableSynthesizer(): {
   synthesizer: SpeechSynthesizerInterface
   finishLast: (reason: SpeechEndReason) => void
} {
   let resolveLast: ((reason: SpeechEndReason) => void) | null = null
   const synthesizer: SpeechSynthesizerInterface = {
      id: 'fake',
      isAvailable: async () => true,
      prepare: () => ({
         play: (onStarted) =>
            new Promise<SpeechEndReason>((resolve) => {
               onStarted?.()
               resolveLast = resolve
            }),
         cancel: () => {
            resolveLast?.('interrupted')
            resolveLast = null
         },
      }),
   }
   return {
      synthesizer,
      finishLast: (reason) => {
         resolveLast?.(reason)
         resolveLast = null
      },
   }
}

describe('BargeIn', () => {
   it('stops the controller on the first non-empty partial while speaking and re-arms on final', async () => {
      const { synthesizer } = controllableSynthesizer()
      const controller = new SpeechController([synthesizer])
      const log: string[] = []
      const bargeIn = new BargeIn(controller, {
         onBargeIn: () => log.push(`barge-in:speaking=${controller.speaking}`),
      })

      const wrapped = bargeIn.attach({
         onPartial: (text) => log.push(`partial:${text}`),
         onFinal: (text) => log.push(`final:${text}`),
      })

      const firstRun = controller.speak('This sentence is long enough to keep playing.', { locale: 'en-US' })
      await flush()
      expect(controller.speaking).toBe(true)

      // Empty partial does not trigger barge-in.
      wrapped.onPartial?.('')
      expect(controller.speaking).toBe(true)

      // First non-empty partial stops controller before calling onBargeIn.
      wrapped.onPartial?.('Wait')
      expect(await firstRun).toBe('interrupted')
      expect(controller.speaking).toBe(false)

      // Subsequent partial in the same utterance does not trigger again even if speaking resumes.
      const secondRun = controller.speak('Another sentence long enough to keep playing.', { locale: 'en-US' })
      await flush()
      wrapped.onPartial?.('Wait a second')
      expect(controller.speaking).toBe(true)

      // Final re-arms barge-in for the next utterance.
      wrapped.onFinal?.('Wait a second')
      wrapped.onPartial?.('Stop now')
      expect(await secondRun).toBe('interrupted')

      expect(log).toEqual([
         'partial:',
         'barge-in:speaking=false',
         'partial:Wait',
         'partial:Wait a second',
         'final:Wait a second',
         'barge-in:speaking=false',
         'partial:Stop now',
      ])
   })

   it('does nothing when the controller is not speaking', () => {
      const { synthesizer } = controllableSynthesizer()
      const controller = new SpeechController([synthesizer])
      let bargeIns = 0
      const bargeIn = new BargeIn(controller, {
         onBargeIn: () => {
            bargeIns += 1
         },
      })
      const wrapped = bargeIn.attach({})

      wrapped.onPartial?.('Hello')
      bargeIn.onVoiceStart()
      expect(bargeIns).toBe(0)
   })

   it('supports local VAD speech-start and avoids double triggering on subsequent partial', async () => {
      const { synthesizer } = controllableSynthesizer()
      const controller = new SpeechController([synthesizer])
      let bargeIns = 0
      const bargeIn = new BargeIn(controller, {
         onBargeIn: () => {
            bargeIns += 1
         },
      })
      const wrapped = bargeIn.attach({})

      const run = controller.speak('A sentence long enough to stay active.', { locale: 'en-US' })
      await flush()
      bargeIn.onVoiceStart()
      expect(await run).toBe('interrupted')
      expect(bargeIns).toBe(1)

      wrapped.onPartial?.('Interrupting')
      expect(bargeIns).toBe(1)
   })
})
