// Reading a QR code from the camera without holding the main thread.
//
// The scanner used to run jsQR on every animation frame at camera resolution on the main thread:
// at 4x CPU that held the thread at 99 % and the preview at 7.5 frames a second (A3 6 Dec). Now,
// in order of preference:
//  1. BarcodeDetector (Chrome on Android, Safari 17+, macOS): the platform decodes off the page.
//  2. jsQR in a Web Worker, fed a 640 px RGBA copy of the frame.
//  3. jsQR here, at 640 px (old WebViews without workers).
// At most 8 looks a second, one at a time; nothing runs while the page is hidden. The video stays
// on screen at full rate either way: the compositor draws it.

/** Longest side of the frame given to jsQR. A wallet QR reads surely at this size. */
const DECODE_PX = 640;
/** Time between looks. */
const LOOK_MS = 125;

type Decode = (data: Uint8ClampedArray, width: number, height: number, opts: { inversionAttempts: "dontInvert" }) => { data: string } | null;
interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue?: string }[]>;
}
type DetectorCtor = (new (o: { formats: string[] }) => Detector) & { getSupportedFormats?: () => Promise<string[]> };

async function platformDetector(): Promise<Detector | null> {
  const Ctor = (globalThis as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const formats = (await Ctor.getSupportedFormats?.()) ?? [];
    if (!formats.includes("qr_code")) return null;
    return new Ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

/**
 * Start looking for a QR code in `video` (already playing). `onCode` is called at most once.
 * Returns the stop function; calling it ends the loop and the worker.
 */
export function startQrDecode(video: HTMLVideoElement, onCode: (text: string) => void): () => void {
  let stopped = false;
  let timer = 0;
  let worker: Worker | null = null;
  let mainDecode: Decode | null = null;
  let detector: Detector | null = null;
  let mode: "detector" | "worker" | "main" | null = null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    worker?.terminate();
    worker = null;
  };
  const found = (text: string) => {
    if (stopped) return;
    stop();
    onCode(text);
  };
  const next = () => {
    if (!stopped) timer = window.setTimeout(look, LOOK_MS);
  };

  /** The current frame at DECODE_PX, as RGBA, or null when there is no frame yet. */
  const frame = (): ImageData | null => {
    if (!ctx || video.readyState < video.HAVE_ENOUGH_DATA || !video.videoWidth) return null;
    const scale = Math.min(1, DECODE_PX / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale);
    const h = Math.round(video.videoHeight * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };

  const fallBackToMain = async () => {
    worker?.terminate();
    worker = null;
    mode = "main";
    try {
      mainDecode = (await import("jsqr")).default as unknown as Decode;
    } catch {
      mainDecode = null;
    }
    next();
  };

  const look = () => {
    if (stopped) return;
    if (document.hidden) return next();
    if (mode === "detector" && detector) {
      if (video.readyState < video.HAVE_ENOUGH_DATA) return next();
      detector.detect(video).then(
        (codes) => {
          const text = codes.find((c) => c.rawValue)?.rawValue;
          if (text) found(text);
          else next();
        },
        () => next(),
      );
      return;
    }
    const img = frame();
    if (!img) return next();
    if (mode === "worker" && worker) {
      // One frame in flight at a time; the answer schedules the next look.
      worker.postMessage({ data: img.data.buffer, width: img.width, height: img.height }, [img.data.buffer]);
      return;
    }
    const code = mainDecode?.(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
    if (code?.data) found(code.data);
    else next();
  };

  void (async () => {
    detector = await platformDetector();
    if (stopped) return;
    if (detector) {
      mode = "detector";
      return next();
    }
    try {
      worker = new Worker(new URL("./qrworker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<{ text: string | null }>) => {
        if (e.data?.text) found(e.data.text);
        else next();
      };
      worker.onerror = () => void fallBackToMain();
      mode = "worker";
      next();
    } catch {
      await fallBackToMain();
    }
  })();

  return stop;
}
