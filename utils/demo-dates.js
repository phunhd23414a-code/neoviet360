// The demo customer's rows (data/*.json) are written around one day, 15/06/2026 in Vietnam. They are read as if that
// day were today: every date moves by the same number of days, so the story always ends yesterday.
// Used by the pages (utils/api-adapter.js) and by the API (neoviet360-backend/src/utils/demoData.js).
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.DemoDates = factory();
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const DAY = 86400000;
  const VN_OFFSET = 7 * 3600000;
  const SAMPLE_DAY = Date.UTC(2026, 5, 15) / DAY;
  const KEYS = new Set(['timestamp', 'createdAt', 'updatedAt', 'nextRunAt', 'lastRunAt', 'dueDate', 'deadline', 'lastUpdated']);
  const FILES = /\/data\/(transactions|budgets|customer-bills|recurring-payments|rewards|savings-goals|split-bills)\.json$/;

  const dayNumber = (now) => Math.floor((Number(now) + VN_OFFSET) / DAY);
  /** '2026-12-24', the date in Vietnam. */
  const vnDay = (now = Date.now()) => new Date(dayNumber(now) * DAY).toISOString().slice(0, 10);
  /** The start of the day in Vietnam. */
  const startOfDay = (now = Date.now()) => new Date(dayNumber(now) * DAY - VN_OFFSET);

  /** A sample date as it is shown on the day of `now`. */
  const move = (value, now = Date.now()) => {
    const time = Date.parse(value);
    return Number.isNaN(time) ? value : new Date(time + (dayNumber(now) - SAMPLE_DAY) * DAY).toISOString();
  };

  /** A copy of the rows with every known date field moved. */
  const shift = (value, now = Date.now()) => {
    if (Array.isArray(value)) return value.map((item) => shift(item, now));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, KEYS.has(key) && typeof item === 'string' ? move(item, now) : shift(item, now)]));
  };

  return { FILES, vnDay, startOfDay, move, shift };
});
