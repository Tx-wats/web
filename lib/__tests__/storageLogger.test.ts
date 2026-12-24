import {
  safeParseStorage,
  onStorageError,
  clearStorageErrorHandlers,
  getLastStorageError,
  storageLogger,
  StorageErrorContext,
} from '../storageLogger';

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem:   (key: string) => store[key] ?? null,
    setItem:   (key: string, value: string) => { store[key] = value; },
    removeItem:(key: string) => { delete store[key]; },
    clear:     () => { store = {}; },
  };
})();
Object.defineProperty(global, 'localStorage', { value: localStorageMock });

beforeEach(() => {
  localStorageMock.clear();
  clearStorageErrorHandlers();
});

describe('safeParseStorage', () => {
  it('returns parsed value for valid JSON', () => {
    localStorage.setItem('key1', JSON.stringify([{ id: 'x' }]));
    expect(safeParseStorage('key1', [])).toEqual([{ id: 'x' }]);
  });

  it('returns fallback for missing key', () => {
    expect(safeParseStorage('missing', [])).toEqual([]);
  });

  it('returns fallback for malformed JSON', () => {
    localStorage.setItem('bad', '{not valid json}');
    expect(safeParseStorage('bad', [])).toEqual([]);
  });

  it('fires onStorageError hook for malformed JSON', () => {
    const received: StorageErrorContext[] = [];
    onStorageError(ctx => received.push(ctx));
    localStorage.setItem('bad2', 'definitely not json');
    safeParseStorage('bad2', null);
    expect(received).toHaveLength(1);
    expect(received[0].key).toBe('bad2');
    expect(received[0].rawValue).toBe('definitely not json');
    expect(received[0].timestamp).toBeTruthy();
  });

  it('does not fire hook for a missing key', () => {
    const received: StorageErrorContext[] = [];
    onStorageError(ctx => received.push(ctx));
    safeParseStorage('not-set', []);
    expect(received).toHaveLength(0);
  });

  it('does not throw if an error handler itself throws', () => {
    onStorageError(() => { throw new Error('handler crash'); });
    localStorage.setItem('bad3', 'bad');
    expect(() => safeParseStorage('bad3', null)).not.toThrow();
  });
});

describe('storageLogger', () => {
  it('exposes a warn method', () => {
    expect(storageLogger).toBeDefined();
    expect(typeof storageLogger.warn).toBe('function');
  });

  it('does not throw when warn is called', () => {
    expect(() => storageLogger.warn('malformed entry skipped')).not.toThrow();
  });
});

describe('onStorageError unsubscribe', () => {
  it('returns a function that stops further notifications', () => {
    const received: StorageErrorContext[] = [];
    const unsubscribe = onStorageError(ctx => received.push(ctx));
    expect(typeof unsubscribe).toBe('function');

    localStorage.setItem('bad7', 'broken');
    safeParseStorage('bad7', null);
    expect(received).toHaveLength(1);

    unsubscribe();

    localStorage.setItem('bad8', 'also broken');
    safeParseStorage('bad8', null);
    expect(received).toHaveLength(1);
  });

  it('only removes the handler that unsubscribed', () => {
    const first: StorageErrorContext[] = [];
    const second: StorageErrorContext[] = [];
    const unsubscribeFirst = onStorageError(ctx => first.push(ctx));
    onStorageError(ctx => second.push(ctx));

    unsubscribeFirst();

    localStorage.setItem('bad9', 'broken');
    safeParseStorage('bad9', null);

    expect(first).toHaveLength(0);
    expect(second).toHaveLength(1);
  });

  it('is safe to call more than once', () => {
    const received: StorageErrorContext[] = [];
    const unsubscribe = onStorageError(ctx => received.push(ctx));
    unsubscribe();
    expect(() => unsubscribe()).not.toThrow();

    localStorage.setItem('bad10', 'broken');
    safeParseStorage('bad10', null);
    expect(received).toHaveLength(0);
  });
});

describe('getLastStorageError', () => {
  it('returns null when no parse error has occurred', () => {
    expect(getLastStorageError()).toBeNull();
  });

  it('returns the key of the most recent parse failure', () => {
    localStorage.setItem('first-bad', 'nope');
    safeParseStorage('first-bad', null);
    expect(getLastStorageError()?.key).toBe('first-bad');

    localStorage.setItem('second-bad', 'also nope');
    safeParseStorage('second-bad', null);
    expect(getLastStorageError()?.key).toBe('second-bad');
  });

  it('includes the raw value and timestamp of the failure', () => {
    localStorage.setItem('bad4', 'garbage');
    safeParseStorage('bad4', null);
    const last = getLastStorageError();
    expect(last?.rawValue).toBe('garbage');
    expect(last?.timestamp).toBeTruthy();
  });

  it('is not updated by successful parses or missing keys', () => {
    localStorage.setItem('bad5', 'broken');
    safeParseStorage('bad5', null);
    const last = getLastStorageError();

    localStorage.setItem('good', JSON.stringify({ ok: true }));
    safeParseStorage('good', null);
    safeParseStorage('absent', null);

    expect(getLastStorageError()).toBe(last);
  });

  it('is reset by clearStorageErrorHandlers', () => {
    localStorage.setItem('bad6', 'broken');
    safeParseStorage('bad6', null);
    expect(getLastStorageError()).not.toBeNull();

    clearStorageErrorHandlers();
    expect(getLastStorageError()).toBeNull();
  });
});
