const DEFAULT_DELAY_MS = 1000;

const toDelay = (entry: string): number => {
  const trimmed = entry.trim();
  const delay = Number(trimmed);

  return /^[0-9]+$/.test(trimmed) && Number.isSafeInteger(delay)
    ? delay
    : DEFAULT_DELAY_MS;
};

const pollDelay = (
  header: string | string[] | undefined,
  pollCount: number
): number => {
  const value = Array.isArray(header) ? header.join(',') : header;

  if (!value) {
    return DEFAULT_DELAY_MS;
  }

  const delays = value.split(',').map(toDelay);
  return delays[Math.min(pollCount, delays.length - 1)];
};

export default pollDelay;
