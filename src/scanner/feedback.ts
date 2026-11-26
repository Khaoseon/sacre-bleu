/**
 * Scan feedback that works without looking at the screen. The visual flash (scanner.css) is
 * the baseline everywhere; sound and vibration add to it where the platform allows:
 *  - sound: Web Audio, unlocked by the first touch (iOS and Chrome require a gesture);
 *  - vibration: navigator.vibrate (Android); iOS Safari has none. On iOS 18+, toggling a
 *    hidden <input type="checkbox" switch> gives a light system haptic: used when available,
 *    to be confirmed on the iPhone recipe (Settings → Diagnostic → "Tester la vibration").
 * The read sound says "code read", never "saved": only the toast's "Ajouté · stock N",
 * shown at the receipt, says the write is done.
 */
import type { Feedback } from './session';
import { diagnostics } from './diagnostics';

type Tone = [frequency: number, start: number, duration: number];
const tones: Record<Feedback, Tone[]> = {
  add: [
    [880, 0, 0.07],
    [1320, 0.08, 0.09],
  ],
  remove: [
    [990, 0, 0.07],
    [660, 0.08, 0.1],
  ],
  unknown: [[520, 0, 0.16]],
  refused: [
    [220, 0, 0.12],
    [196, 0.14, 0.16],
  ],
};
const patterns: Record<Feedback, number | number[]> = {
  add: 35,
  remove: [30, 40, 30],
  unknown: 20,
  refused: [80, 60, 80],
};
/** The scanner screen listens for 'flash' events to colour the camera border. */
export const scanFlash = new EventTarget();
let context: AudioContext | null = null;
let switchLabel: HTMLLabelElement | null = null;
const SOUND_KEY = 'app-reserve.scan-sound.v1';

export function soundEnabled() {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}
export function setSoundEnabled(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    /* Applies until the next launch. */
  }
}
/** Call from a touch: creates or resumes the audio context (no sound is played). */
export function unlockAudio() {
  try {
    const Context =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    context ??= new Context();
    if (context.state === 'suspended') void context.resume();
  } catch {
    context = null;
  }
}
export function audioState(): string {
  return context?.state ?? (window.AudioContext ? 'locked' : 'unsupported');
}
/** iOS 18 switch control: a programmatic toggle produces the system tick. */
function iosSwitch() {
  if (switchLabel?.isConnected) return switchLabel;
  const probe = document.createElement('input');
  probe.setAttribute('switch', '');
  if (!('switch' in probe) && !/iPhone|iPad/.test(navigator.userAgent)) return null;
  const label = document.createElement('label');
  label.setAttribute('aria-hidden', 'true');
  label.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;';
  probe.type = 'checkbox';
  probe.tabIndex = -1;
  label.append(probe);
  document.body.append(label);
  switchLabel = label;
  return label;
}
export function vibrationSupport(): 'vibrate' | 'ios-switch' | 'none' {
  if (typeof navigator.vibrate === 'function') return 'vibrate';
  return /iPhone|iPad/.test(navigator.userAgent) ? 'ios-switch' : 'none';
}
function haptic(kind: Feedback) {
  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate(patterns[kind]);
    return;
  }
  const label = iosSwitch();
  if (!label) return;
  const active = document.activeElement;
  label.click();
  if (kind === 'refused' || kind === 'remove') setTimeout(() => label.click(), 90);
  // The hidden switch never keeps the focus.
  if (active instanceof HTMLElement && document.activeElement !== active)
    active.focus({ preventScroll: true });
}
function sound(kind: Feedback) {
  if (!context || context.state !== 'running' || !soundEnabled()) return;
  const start = context.currentTime + 0.01;
  for (const [frequency, at, duration] of tones[kind]) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = kind === 'refused' ? 'square' : 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start + at);
    gain.gain.exponentialRampToValueAtTime(kind === 'refused' ? 0.08 : 0.18, start + at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + at + duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start + at);
    oscillator.stop(start + at + duration + 0.02);
  }
}
export function playFeedback(kind: Feedback) {
  scanFlash.dispatchEvent(new CustomEvent('flash', { detail: kind }));
  try {
    sound(kind);
    haptic(kind);
  } catch (error) {
    diagnostics.record('feedback-error', String((error as Error)?.name ?? error));
  }
}
