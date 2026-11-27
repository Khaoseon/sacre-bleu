/**
 * In-memory scanner diagnostics for the iPhone recipe (Settings → Diagnostic): the last 50
 * events and the capabilities seen. Never persisted, never sent: the owner copies the report
 * by hand. Contains product barcodes and technical states, no account, name or reserve data.
 */
export interface DiagnosticEvent {
  at: number;
  kind: string;
  detail?: string;
}
export interface CameraReport {
  /** Track settings obtained (resolution, focus, device label). */
  settings?: Record<string, unknown>;
  /** getCapabilities(): focus modes, torch, zoom, resolution ranges. */
  capabilities?: Record<string, unknown>;
  label?: string;
  /** Lens labels offered by the browser. */
  cameras?: string[];
  decodeMs?: { count: number; total: number; max: number };
}
const MAX_EVENTS = 50;
let events: DiagnosticEvent[] = [];
let camera: CameraReport = {};
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  listeners.forEach((listener) => listener());
};
export const diagnostics = {
  record(kind: string, detail?: string) {
    events = [...events.slice(-(MAX_EVENTS - 1)), { at: Date.now(), kind, detail }];
    notify();
  },
  camera(patch: Partial<CameraReport>) {
    camera = { ...camera, ...patch };
    notify();
  },
  decode(ms: number) {
    const current = camera.decodeMs ?? { count: 0, total: 0, max: 0 };
    camera = {
      ...camera,
      decodeMs: {
        count: current.count + 1,
        total: current.total + ms,
        max: Math.max(current.max, ms),
      },
    };
    // Decoding happens every 150 ms: no re-render for it.
  },
  events: () => events,
  cameraReport: () => camera,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  version: () => version,
  /** Tests only. */
  reset() {
    events = [];
    camera = {};
    notify();
  },
};

/** The text pasted into the chat: one « label: value » line per row, then the events. */
export function diagnosticReport(rows: [string, string][], events: DiagnosticEvent[], now: Date) {
  return [
    'Sacré bleu · diagnostic',
    now.toISOString(),
    // Some labels are shared with the interface and already end with a colon.
    ...rows.map(([key, value]) => `${key.replace(/\s*:\s*$/, '')}: ${value}`),
    '',
    ...events.map(
      (event) =>
        `${new Date(event.at).toISOString().slice(11, 23)} ${event.kind}${event.detail ? ' ' + event.detail : ''}`,
    ),
  ].join('\n');
}
