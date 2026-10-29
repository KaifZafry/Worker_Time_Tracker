import { useEffect, useRef, useState } from 'react';

/**
 * Elapsed ms since the server's `startedAt`, corrected for this device's clock skew.
 *
 * The skew (server time minus device time) is measured once per `serverNow` value, i.e. when the server
 * last told us the time. It must NOT be recomputed on every render: doing so cancels out the passing of
 * time and freezes the timer.
 */
export function useElapsed(startedAt: string | undefined, serverNow: string | undefined) {
  const calibration = useRef<{ serverNow?: string; skewMs: number }>({ skewMs: 0 });
  if (serverNow && calibration.current.serverNow !== serverNow) {
    calibration.current = { serverNow, skewMs: new Date(serverNow).getTime() - Date.now() };
  }

  const [, tick] = useState(0);
  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  return startedAt ? Math.max(0, Date.now() + calibration.current.skewMs - new Date(startedAt).getTime()) : 0;
}
