# Camera scanner

Continuous scanning session of phase 3b ([refonte/PHASE3B.md](refonte/PHASE3B.md)); product rules in [SPEC.md](SPEC.md), tests in [TESTING.md](TESTING.md), phone acceptance in [refonte/RECETTE.md](refonte/RECETTE.md).

## Decoder and lifecycle

The project locks ZXing Browser 0.2.1 and ZXing JS 0.23.0. `src/scanner/decoder.ts` loads when the camera opens, in a separate same-origin chunk, cached on first use. It uses canvas/video and `getUserMedia`, not a mandatory native BarcodeDetector. No CDN, no frame upload.

`src/scanner/camera.ts` owns tracks; `src/screens/ScannerScreen.tsx` owns the screen. Rear video with ideal 1920×1080, no audio, muted inline playback; continuous focus only when announced; a lens chosen in Settings is remembered on the device (the list comes from the last camera session). The camera starts without a tap when this device opened it before (`app-reserve.camera-granted.v1`, cleared after a refusal) or when the Permissions API says granted; it stops in the background, on pagehide and when leaving the screen, and restarts on return under the same condition. Decoding pauses while a sheet covers the camera; a pause is never taken as a withdrawal.

Settings → Diagnostic shows the display mode (tab or PWA), the camera permission, the track settings and capabilities obtained, the lenses, decoding time, vibration and audio support, sync state and the last 50 scanner events, with « Copier le rapport » (product codes and technical states only).

## Recognition

Pure rules in `ScanRecognition` (`src/model.ts`), tested without optics:

1. Camera codes have 8, 12 or 13 digits, a valid modulo-10 check and are not all zeroes. Never converted to a number.
2. At least three matching observations over at least 240 ms; a gap over 500 ms restarts stabilisation.
3. The accepted code stays locked while it is read; a different stable code is accepted at once.
4. The same code is re-armed once it has not been seen for 1 s, on at least 3 empty frames. After a pause (sheet, mode change, camera restart) the second is counted from the first empty frame. A phone decoding a frame every 300 ms still re-arms a package taken away 1.2 s.

Blur can look like a withdrawal: optics are no proof. The toast's ×N corrects the count in one tap.

UPC-A and its leading-zero EAN-13 share one lock; decoding keeps the leading zero; catalogue search tries the exact code first. Stored codes are never rewritten.

## Session and writes

`src/scanner/session.ts` sits between the latch and the store, without DOM. A group is one product, one mode, presentations less than 10 s apart. First presentation: `scan`. Next ones: the wanted total as `adjust_scan`, sent when the previous answer is back. `scan_stale` (another write in between): the uncounted presentations go as a new scan and a new group. Remove mode never asks for more than the stock the group started from; at zero it refuses without a request. Unknown code: Open Food Facts first (waiting for the shared slot up to 20 s), then `create_incomplete` with the presentations made meanwhile; `barcode_taken` (the other phone created it) becomes a scan of the existing product.

Every write goes through `SharedPantryStore.submit*` as a quiet intention: journaled, replayed with the same key after a lost answer, its final outcome (receipt, refusal or local failure) settling the group. Nothing is shown as done before that receipt.

The physical journeys of earlier phases are historical; browser suites use a synthetic decoder (Chromium fake camera, WebKit stub track). They prove the session logic and layout, not autofocus, lenses, iOS or speed: that is the phone recipe.
