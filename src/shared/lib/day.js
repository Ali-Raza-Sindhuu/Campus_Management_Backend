/** Today in Pakistan (YYYY-MM-DD). In UTC, and so inside Docker, it is still yesterday until 05:00. */
export const pakistanToday = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
