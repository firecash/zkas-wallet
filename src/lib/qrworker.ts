// The QR decoder off the main thread (see qrscan.ts). Receives one RGBA frame at a time and answers
// with the text of the code in it, or null.
import jsQR from "jsqr";

self.onmessage = (e: MessageEvent<{ data: ArrayBuffer; width: number; height: number }>) => {
  const { data, width, height } = e.data;
  let text: string | null = null;
  try {
    text = jsQR(new Uint8ClampedArray(data), width, height, { inversionAttempts: "dontInvert" })?.data || null;
  } catch {
    text = null;
  }
  (self as unknown as Worker).postMessage({ text });
};
