import { useCallback, useEffect, useRef } from "react";

export function useAsyncResult<T>(cancelValue: T) {
  const pendingRef = useRef<Promise<T> | null>(null);
  const resolveRef = useRef<((value: T) => void) | null>(null);

  const cancelValueRef = useRef(cancelValue);
  cancelValueRef.current = cancelValue;

  const resolve = useCallback((value: T) => {
    resolveRef.current?.(value);
    resolveRef.current = pendingRef.current = null;
  }, []);

  const wait = useCallback((): Promise<T> => {
    resolveRef.current?.(cancelValueRef.current);

    const { promise, resolve } = Promise.withResolvers<T>();
    resolveRef.current = resolve;
    pendingRef.current = promise;

    return promise;
  }, []);

  useEffect(() => () => resolveRef.current?.(cancelValueRef.current), []);

  return {
    wait,
    resolve,
    get isPending() {
      return pendingRef.current !== null;
    },
  };
}
