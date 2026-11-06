const transientConnectionCodes = new Set([
  'ECONNABORTED',
  'ECONNRESET',
  'EPIPE',
  'ESOCKET',
  'ETIMEDOUT',
  'PROTOCOL_CONNECTION_LOST',
]);

const transientConnectionMessage = /can't add new command when connection is in closed state|connection (?:is )?closed|connection lost|connection terminated|server has gone away|socket hang up/i;

export function isTransientDatabaseConnectionError(error: unknown): boolean {
  const pending: unknown[] = [error];
  const visited = new Set<object>();

  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);

    const candidate = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
      original?: unknown;
      parent?: unknown;
    };
    if ((typeof candidate.code === 'string' && transientConnectionCodes.has(candidate.code))
      || (typeof candidate.message === 'string' && transientConnectionMessage.test(candidate.message))) {
      return true;
    }

    pending.push(candidate.cause, candidate.original, candidate.parent);
  }

  return false;
}

export async function retryDatabaseOperation<T>(
  operation: () => Promise<T>,
  recoverConnection: () => Promise<void>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isTransientDatabaseConnectionError(error)) throw error;

    console.warn('Admission draft database connection failed; retrying once with a fresh connection.', {
      message: error instanceof Error ? error.message : String(error),
    });
    await recoverConnection();
    return operation();
  }
}
