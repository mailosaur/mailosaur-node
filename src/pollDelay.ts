const DEFAULT_DELAY_MS = 1000;

/**
 * Returns how long to wait, in milliseconds, before the next poll. The
 * `x-ms-delay` header lists a delay for each poll in turn, and the last one
 * repeats once the list runs out.
 */
const pollDelay = (
  header: string | string[] | undefined,
  pollCount: number
): number => {
  const value = Array.isArray(header) ? header.join(',') : header;

  if (!value) {
    return DEFAULT_DELAY_MS;
  }

  const delays = value.split(',').map(entry => {
    const trimmed = entry.trim();
    return /^\d+$/.test(trimmed) ? Number(trimmed) : DEFAULT_DELAY_MS;
  });

  return delays[Math.min(pollCount, delays.length - 1)];
};

export default pollDelay;
