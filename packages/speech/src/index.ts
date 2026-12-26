export { collectAudio, SpeechAudioError, supportsStreaming } from './audioProvider'
export type {
   SpeechAudioErrorCode,
   SpeechAudioProviderInterface,
   SpeechAudioRequestOptionsInterface,
   SpeechAudioResultInterface,
} from './audioProvider'
export { BargeIn } from './BargeIn'
export type { BargeInOptionsInterface } from './BargeIn'
export { createLatencyTracker, withLatency } from './latency'
export type { LatencySnapshotInterface, LatencyTrackerInterface } from './latency'
export { SpeechController } from './SpeechController'
export { MAX_SENTENCE_CHARS, MIN_SENTENCE_CHARS, splitSentences } from './splitSentences'
export { SpeechToTextError } from './stt'
export type {
   SpeechToTextEndOfUtterance,
   SpeechToTextErrorCode,
   SpeechToTextEventsInterface,
   SpeechToTextOptionsInterface,
   SpeechToTextProviderInterface,
   SpeechToTextSampleRate,
   SpeechToTextSessionInterface,
} from './stt'
export type {
   PreparedUtteranceInterface,
   SpeechEndReason,
   SpeechEventsInterface,
   SpeechOptionsInterface,
   SpeechSynthesizerInterface,
} from './types'
export { EnergyVoiceActivityDetector, float32ToPcm16, pcm16ToFloat32 } from './voiceActivity'
export type { EnergyVoiceActivityOptionsInterface, VoiceActivityEvent } from './voiceActivity'
