const SECOND = 1000;
const MINUTE = 60 * SECOND;

/**
 * How long to wait before asking about a job again: rarely while a lot of time
 * is left, and more often towards the end.
 *
 * @param {number | null} timeLeft the server's estimate in milliseconds
 * @returns {number}
 */
export function pollDelay(timeLeft) {
  return Math.min(Math.max((timeLeft ?? 0) / 4, 2 * SECOND), 30 * SECOND);
}

/**
 * @param {number} position the place in line, where 1 is the next to start
 * @returns {string}
 */
export function describePosition(position) {
  return position === 1
    ? 'It is next in line.'
    : `It is number ${position} in line.`;
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function describeSize(bytes) {
  const [unit, divisor] = [
    ['GB', 1e9],
    ['MB', 1e6],
  ].find(([, size]) => bytes >= size) ?? ['kB', 1e3];
  const amount = bytes / divisor;
  return `${amount < 10 ? amount.toFixed(1) : Math.round(amount)} ${unit}`;
}

/**
 * @param {number} duration in milliseconds
 * @returns {string}
 */
export function describeDuration(duration) {
  if (duration < MINUTE) {
    return 'Less than a minute';
  }

  const minutes = Math.round(duration / MINUTE);
  return minutes < 60
    ? `About ${minutes} min`
    : `About ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * @param {number | null} timeLeft the server's estimate in milliseconds
 * @returns {string}
 */
export function describeTimeLeft(timeLeft) {
  if (timeLeft === null) {
    return 'Working out how long it will take.';
  }

  // Every tile is in, and what remains is not part of the estimate.
  if (timeLeft <= 0) {
    return 'Packing the files.';
  }

  return `${describeDuration(timeLeft)} left.`;
}
