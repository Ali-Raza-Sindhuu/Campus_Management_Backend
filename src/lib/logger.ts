const levels = { error: 0, warn: 1, info: 2, debug: 3 } as const;
const configured = levels[(process.env.LOG_LEVEL as keyof typeof levels) ?? 'info'] ?? levels.info;
export const logger = {
  error: (...args: unknown[]) => console.error(...args),
  warn: (...args: unknown[]) => configured >= levels.warn && console.warn(...args),
  info: (...args: unknown[]) => configured >= levels.info && console.info(...args),
  debug: (...args: unknown[]) => configured >= levels.debug && console.debug(...args),
};
