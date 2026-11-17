/** A failure whose message is safe and useful to show the user as-is. */
export class ActionFailure extends Error {}
export type CaptureFailure = 'capture' | 'denied' | 'unavailable' | 'device' | 'empty' | 'limit' | 'systemUnavailable' | 'systemAccess';
export function captureFailureText(reason: CaptureFailure): string {
  return {
    capture: 'Microphone capture failed. Check your input device and try again.',
    denied: 'Microphone access was blocked. On Linux set the Jarvis "microphone" setting to "system", or type your request.',
    unavailable: 'The microphone is not available in this view. Type your request instead.',
    device: 'The microphone could not be opened. Check your default input and whether another app is using it.',
    empty: 'No audio was captured. Check your default microphone and try again.',
    limit: 'Recording reached the two minute limit. Try a shorter request.',
    systemUnavailable: 'System microphone capture needs Linux with /usr/bin/pw-record (PipeWire).',
    systemAccess: 'System microphone access failed. Check that PipeWire is running and your input is enabled.',
  }[reason];
}
