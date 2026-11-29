import { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    BarcodeDetector?: {
      new (opts?: { formats: string[] }): { detect(src: CanvasImageSource): Promise<{ rawValue: string; format: string }[]> };
      getSupportedFormats(): Promise<string[]>;
    };
  }
}

/**
 * Camera barcode scanner using the browser's BarcodeDetector (built into
 * Chrome on Android). Typing the number is always offered as a fallback.
 */
export function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const done = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    (async () => {
      if (!window.BarcodeDetector) {
        setError("This browser can't scan barcodes. Type the number under the barcode instead.");
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('The camera needs a secure (https) connection. Type the number instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch {
        setError('Camera access was blocked. Allow the camera for Mise in Chrome settings, or type the number.');
        return;
      }
      if (stopped || !video.current) return;
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      const tick = async () => {
        if (stopped || done.current || !video.current) return;
        try {
          const codes = await detector.detect(video.current);
          const hit = codes.find((c) => /^\d{6,14}$/.test(c.rawValue));
          if (hit) {
            done.current = true;
            navigator.vibrate?.(60);
            onCode(hit.rawValue);
            return;
          }
        } catch {
          /* frame not ready */
        }
        raf = window.setTimeout(() => void tick(), 180);
      };
      void tick();
    })();
    return () => {
      stopped = true;
      clearTimeout(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);

  return (
    <div className="stack lg">
      {!error ? (
        <div className="scanner">
          <video ref={video} playsInline muted />
          <div className="frame" />
        </div>
      ) : (
        <p className="card warn small">{error}</p>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (/^\d{6,14}$/.test(manual)) onCode(manual);
        }}
      >
        <input className="input grow" inputMode="numeric" pattern="\d{6,14}" placeholder="Or type the barcode number" value={manual} onChange={(e) => setManual(e.target.value.replace(/\D/g, ''))} aria-label="Barcode number" />
        <button className="btn" disabled={!/^\d{6,14}$/.test(manual)}>
          Look up
        </button>
      </form>
    </div>
  );
}
