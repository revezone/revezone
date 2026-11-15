export async function withRequestTimeout<T>(
  parent: AbortSignal | undefined,
  milliseconds: number,
  run: (signal: AbortSignal) => Promise<T>
) {
  const timeout = AbortSignal.timeout(milliseconds);
  if (!parent) return run(timeout);
  parent.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(parent.reason);
  const expire = () => controller.abort(timeout.reason);
  parent.addEventListener('abort', cancel, { once: true });
  timeout.addEventListener('abort', expire, { once: true });
  try {
    return await run(controller.signal);
  } finally {
    parent.removeEventListener('abort', cancel);
    timeout.removeEventListener('abort', expire);
  }
}
