/** Short vibration on devices that support it (most Android browsers; iOS Safari ignores it). Never throws. */
export function haptic(pattern: number | number[] = 30) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported or blocked: feedback is a nicety, not a requirement */
  }
}
