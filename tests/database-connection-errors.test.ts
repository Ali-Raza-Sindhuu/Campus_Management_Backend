import { describe, expect, it, vi } from 'vitest';
import { isTransientDatabaseConnectionError, retryDatabaseOperation } from '../src/db/connectionErrors.js';

describe('database connection failure recovery', () => {
  it('recognizes closed MySQL connections nested in Sequelize errors', () => {
    const error = Object.assign(new Error('Database query failed'), {
      parent: new Error("Can't add new command when connection is in closed state"),
    });

    expect(isTransientDatabaseConnectionError(error)).toBe(true);
  });

  it('recognizes transient MySQL connection codes', () => {
    expect(isTransientDatabaseConnectionError({ code: 'PROTOCOL_CONNECTION_LOST' })).toBe(true);
    expect(isTransientDatabaseConnectionError({ code: 'ER_BAD_FIELD_ERROR', message: 'Unknown column' })).toBe(false);
  });

  it('recovers and retries a transient database operation once', async () => {
    const recover = vi.fn().mockResolvedValue(undefined);
    const operation = vi.fn()
      .mockRejectedValueOnce(new Error('Connection is closed'))
      .mockResolvedValue('saved');

    await expect(retryDatabaseOperation(operation, recover)).resolves.toBe('saved');
    expect(operation).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledOnce();
  });

  it('does not retry application errors', async () => {
    const recover = vi.fn().mockResolvedValue(undefined);
    const operation = vi.fn().mockRejectedValue(new Error('Invalid application draft'));

    await expect(retryDatabaseOperation(operation, recover)).rejects.toThrow('Invalid application draft');
    expect(operation).toHaveBeenCalledOnce();
    expect(recover).not.toHaveBeenCalled();
  });
});
