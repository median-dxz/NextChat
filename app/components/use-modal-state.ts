import { useCallback, useState } from "react";

export function useModalState<T = void>() {
  const [state, setState] = useState<{ data?: T; isOpen: boolean }>();
  const show = useCallback((data: T) => setState({ data, isOpen: true }), []);
  const close = useCallback(() => setState((state) => ({ ...state, isOpen: false })), []);
  const clear = useCallback(() => setState(undefined), []);

  return {
    data: state?.data,
    show,
    close,
    modalProps: {
      open: state?.isOpen ?? false,
      onClose: close,
      onExited: clear,
    },
  };
}
