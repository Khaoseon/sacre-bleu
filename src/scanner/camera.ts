import { ScanRecognition } from '../model';
import { diagnostics } from './diagnostics';
import { readCameraChoice, saveCameraChoice, type CameraChoice } from './preference';

export type CameraStatus = 'idle' | 'starting' | 'running' | 'paused' | 'error';
export interface CameraView {
  status: CameraStatus;
  error: string;
  torch: boolean;
  lit: boolean;
  cameras: { id: string; label: string }[];
  cameraId: string;
}
export interface Decoder {
  read(video: HTMLVideoElement): string | null;
  dispose(): void;
}
export interface CameraRuntime {
  secure: () => boolean;
  getMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  loadDecoder: () => Promise<Decoder>;
  later: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel: (timer: ReturnType<typeof setTimeout>) => void;
  now: () => number;
  devices?: () => Promise<Pick<MediaDeviceInfo, 'deviceId' | 'label' | 'kind'>[]>;
  readChoice?: () => CameraChoice | null;
  saveChoice?: (choice: CameraChoice | null) => void;
}
const browserRuntime: CameraRuntime = {
  secure: () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia,
  getMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  loadDecoder: async () => (await import('./decoder')).createDecoder(),
  later: (callback, delay) => setTimeout(callback, delay),
  cancel: (timer) => clearTimeout(timer),
  now: () => performance.now(),
  devices: () => navigator.mediaDevices.enumerateDevices(),
  readChoice: readCameraChoice,
  saveChoice: saveCameraChoice,
};

/** Preferences observed on the two recipe phones, not a universal quality ranking. */
export function preferredCamera(cameras: CameraView['cameras']): string | undefined {
  const normalize = (label: string) =>
    label
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  return cameras.find(({ label }) => {
    const name = normalize(label);
    return (
      /^camera\s+0\s*,\s*facing\s+back$/.test(name) ||
      name === 'double camera grand angle arriere' ||
      name === 'back dual wide camera'
    );
  })?.id;
}

export function cameraError(error: unknown): string {
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Caméra refusée. Autorisez-la dans les réglages du navigateur, puis réessayez.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'Aucune caméra disponible. Utilisez la saisie du code.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'Caméra interrompue ou occupée. Fermez les autres applications puis réessayez.';
  return 'Caméra indisponible. Réessayez ou saisissez le code.';
}

/**
 * The lens chosen automatically by the last camera session of this page (memory only). A
 * new session (coming back to the scanner) opens it directly instead of opening the
 * browser's default lens first and switching (about 0.9 s on the Samsung of the recipe).
 */
export const automaticLens = { id: '' };

/** Owns every track, including streams arriving after cancellation of a permission prompt. */
export class CameraSession {
  private generation = 0;
  private disposed = false;
  private stream: MediaStream | null = null;
  private decoder: Decoder | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private detach: (() => void) | null = null;
  private selectedDeviceId = '';
  private autoChoiceMade = false;
  private automaticDeviceId = '';
  private continuousFocus = false;
  private view: CameraView = {
    status: 'idle',
    error: '',
    torch: false,
    lit: false,
    cameras: [],
    cameraId: '',
  };

  constructor(
    private video: HTMLVideoElement,
    private recognition: ScanRecognition,
    private blocked: () => boolean,
    private onCode: (code: string) => void,
    private changed: (view: CameraView) => void,
    private runtime: CameraRuntime = browserRuntime,
  ) {}

  private publish(patch: Partial<CameraView>) {
    if (this.disposed) return;
    this.view = { ...this.view, ...patch };
    this.changed(this.view);
  }

  stop(status: CameraStatus = 'idle') {
    if (this.stream) diagnostics.record('camera-stop', status);
    this.generation++;
    if (this.timer !== null) this.runtime.cancel(this.timer);
    this.timer = null;
    this.detach?.();
    this.detach = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.decoder?.dispose();
    this.decoder = null;
    this.continuousFocus = false;
    this.video.pause();
    this.video.srcObject = null;
    // A pause, mode change or network wait is never evidence that an item left the frame.
    this.recognition.suspend();
    this.publish({ status, torch: false, lit: false, error: '' });
  }

  /**
   * `automatic`: opened without a tap (opening the scanner, coming back to it). iOS may ask
   * for the permission again at each launch of the installed app; a refusal then simply
   * leaves the « Activer la caméra » button, without an alarming message (phase 4).
   */
  async start(options: { automatic?: boolean } = {}) {
    if (this.disposed || this.view.status === 'starting' || this.view.status === 'running') return;
    if (
      !this.autoChoiceMade &&
      !this.selectedDeviceId &&
      automaticLens.id &&
      !this.runtime.readChoice?.()
    ) {
      this.autoChoiceMade = true;
      this.selectedDeviceId = automaticLens.id;
      this.automaticDeviceId = automaticLens.id;
    }
    this.stop();
    if (!this.runtime.secure()) {
      this.publish({
        status: 'error',
        error: 'La caméra nécessite une connexion HTTPS sécurisée et un navigateur compatible.',
      });
      return;
    }
    const generation = this.generation;
    this.publish({ status: 'starting' });
    try {
      const stream = await this.runtime.getMedia({
        audio: false,
        video: {
          ...(this.selectedDeviceId
            ? { deviceId: { exact: this.selectedDeviceId } }
            : { facingMode: { ideal: 'environment' } }),
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      if (generation !== this.generation || this.disposed) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      const interrupted = () => this.stop('paused');
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') throw new DOMException('', 'NotReadableError');
      const preferred = await this.discoverCameras(track, generation);
      if (generation !== this.generation || this.disposed) return;
      if (!this.autoChoiceMade && !this.selectedDeviceId && preferred) {
        this.autoChoiceMade = true;
        this.selectedDeviceId = preferred;
        this.automaticDeviceId = preferred;
        automaticLens.id = preferred;
        if (track.getSettings?.().deviceId !== preferred) {
          // Close the provisional stream before opening the preferred lens; no decoding yet.
          this.stop();
          await this.start();
          return;
        }
      }
      let capabilities: MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] } = {};
      try {
        capabilities = track.getCapabilities?.() ?? {};
      } catch {
        /* Optional API. */
      }
      if (capabilities.focusMode?.includes('continuous')) {
        try {
          // Configure before listening for mute: hardware reconfiguration may briefly mute the track.
          await track.applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          });
          if (generation === this.generation && !this.disposed) this.continuousFocus = true;
        } catch {
          /* An optional focus setting must not prevent manual fallback or scanning. */
        }
        if (generation !== this.generation || this.disposed) return;
      }
      track.addEventListener('ended', interrupted);
      track.addEventListener('mute', interrupted);
      this.video.addEventListener('pause', interrupted);
      this.detach = () => {
        track.removeEventListener('ended', interrupted);
        track.removeEventListener('mute', interrupted);
        this.video.removeEventListener('pause', interrupted);
      };
      this.video.muted = true;
      this.video.playsInline = true;
      this.video.srcObject = stream;
      await this.video.play();
      if (generation !== this.generation || this.disposed) return;
      const decoder = await this.runtime.loadDecoder();
      if (generation !== this.generation || this.disposed) {
        decoder.dispose();
        return;
      }
      this.decoder = decoder;
      this.publish({ status: 'running', torch: capabilities.torch === true });
      grantedCamera(true);
      let settings: Record<string, unknown> = {};
      try {
        settings = { ...(track.getSettings?.() ?? {}) };
        delete settings.deviceId;
        delete settings.groupId;
      } catch {
        /* Optional API. */
      }
      diagnostics.camera({
        label: track.label,
        settings,
        capabilities: JSON.parse(JSON.stringify(capabilities)) as Record<string, unknown>,
        cameras: this.view.cameras.map((camera) => camera.label),
      });
      diagnostics.record('camera-running', `${settings.width ?? '?'}×${settings.height ?? '?'}`);
      const tick = () => {
        if (generation !== this.generation || this.disposed) return;
        try {
          if (
            this.blocked() ||
            this.video.readyState < 2 ||
            !this.video.videoWidth ||
            !this.video.videoHeight
          )
            this.recognition.suspend();
          else {
            const started = this.runtime.now();
            const read = decoder.read(this.video);
            diagnostics.decode(this.runtime.now() - started);
            const code = this.recognition.observe(read, this.runtime.now());
            if (code) this.onCode(code);
          }
          if (generation === this.generation) this.timer = this.runtime.later(tick, 150);
        } catch (error) {
          this.stop();
          this.publish({ status: 'error', error: cameraError(error) });
        }
      };
      tick();
    } catch (error) {
      if (generation !== this.generation || this.disposed) return;
      if (
        this.automaticDeviceId &&
        this.selectedDeviceId === this.automaticDeviceId &&
        ['OverconstrainedError', 'NotFoundError', 'NotReadableError', 'AbortError'].includes(
          (error as { name?: string })?.name ?? '',
        )
      ) {
        // One fallback to the browser's rear camera, never another automatic selection loop.
        this.selectedDeviceId = '';
        this.automaticDeviceId = '';
        automaticLens.id = '';
        this.stop();
        await this.start(options);
        return;
      }
      this.stop();
      const name = (error as { name?: string })?.name ?? 'Error';
      const refused = name === 'NotAllowedError' || name === 'SecurityError';
      if (refused) grantedCamera(false);
      diagnostics.record('camera-error', options.automatic ? `${name} (automatic)` : name);
      // Not opened by a tap: the next tap asks again; the device no longer opens it alone.
      if (refused && options.automatic) this.publish({ status: 'idle', error: '' });
      else this.publish({ status: 'error', error: cameraError(error) });
    }
  }

  private async discoverCameras(track: MediaStreamTrack, generation: number) {
    if (!this.runtime.devices) return;
    try {
      // Enumerate only AFTER the user's camera permission; keep device identifiers in memory.
      const devices = await this.runtime.devices();
      if (generation !== this.generation || this.disposed) return;
      const cameras = devices
        .filter((device) => device.kind === 'videoinput' && device.deviceId)
        .map((device, index) => ({
          id: device.deviceId,
          label: device.label || `Caméra ${index + 1}`,
        }));
      const cameraId = track.getSettings?.().deviceId ?? this.selectedDeviceId;
      this.publish({ cameras, cameraId });
      knownCameras.list = cameras;
      const saved = this.runtime.readChoice?.();
      const remembered =
        saved &&
        (cameras.find((camera) => camera.id === saved.id) ??
          cameras.find((camera) => camera.label === saved.label));
      if (remembered) return remembered.id;
      return preferredCamera(cameras);
    } catch {
      /* Camera enumeration is optional and must not interrupt the live reader. */
    }
  }

  async selectCamera(id: string) {
    if (
      this.disposed ||
      this.view.status === 'starting' ||
      (id && !this.view.cameras.some((camera) => camera.id === id))
    )
      return;
    try {
      this.runtime.saveChoice?.(this.view.cameras.find((camera) => camera.id === id) ?? null);
    } catch {
      this.publish({
        error: 'Impossible de mémoriser la caméra. Le choix précédent est conservé.',
      });
      return;
    }
    this.selectedDeviceId = id;
    this.autoChoiceMade = true;
    this.automaticDeviceId = '';
    this.stop();
    this.publish({ cameraId: id });
    await this.start();
  }

  async toggleTorch() {
    const track = this.stream?.getVideoTracks()[0];
    if (!track || !this.view.torch) return;
    const generation = this.generation;
    const lit = !this.view.lit;
    try {
      await track.applyConstraints({
        advanced: [
          {
            torch: lit,
            ...(this.continuousFocus ? { focusMode: 'continuous' } : {}),
          } as MediaTrackConstraintSet,
        ],
      });
      if (generation === this.generation) this.publish({ lit, error: '' });
    } catch {
      if (generation === this.generation)
        this.publish({ error: 'Lampe indisponible sur cet appareil.', torch: false });
    }
  }

  dispose() {
    this.stop();
    this.disposed = true;
  }
}

/**
 * The camera stops in the background and on pagehide. Coming back to the foreground,
 * `resume` (when given) restarts it: the scanner passes it only once the permission is
 * known to be granted on this device, so no prompt appears without a gesture.
 */
export function bindCameraLifecycle(
  session: CameraSession,
  doc: Document = document,
  win: Window = window,
  resume?: () => void,
) {
  const visibility = () => {
    if (doc.visibilityState !== 'visible') session.stop('paused');
    else resume?.();
  };
  const hide = () => session.stop('paused');
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('pagehide', hide);
  return () => {
    doc.removeEventListener('visibilitychange', visibility);
    win.removeEventListener('pagehide', hide);
    session.dispose();
  };
}

/** Lenses seen by the last camera session, for the choice in Settings (memory only). */
export const knownCameras: { list: CameraView['cameras'] } = { list: [] };
const GRANTED_KEY = 'app-reserve.camera-granted.v1';
/** Remembers on this device that the camera opened once (cleared after a refusal). */
export function grantedCamera(value?: boolean): boolean {
  try {
    if (value === true) localStorage.setItem(GRANTED_KEY, '1');
    if (value === false) localStorage.removeItem(GRANTED_KEY);
    return localStorage.getItem(GRANTED_KEY) === '1';
  } catch {
    return false;
  }
}
/**
 * Whether the scanner may open the camera without a tap: the Permissions API says granted,
 * or (Safari, where the query is limited) the camera already opened on this device.
 */
export async function cameraAllowed(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: 'camera' as PermissionName });
    if (status?.state === 'granted') return true;
    if (status?.state === 'denied') return false;
  } catch {
    /* Not supported for camera: fall back to this device's memory. */
  }
  return grantedCamera();
}
