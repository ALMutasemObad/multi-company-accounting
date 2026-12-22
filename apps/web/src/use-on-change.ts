import { useState } from "react";

/**
 * Resets local state when a value changes, during render instead of in an effect,
 * so no frame shows the old state. `reset` may only set state of the calling
 * component, and it does not run on mount.
 * https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
 */
export function useOnChange(value: unknown, reset: () => void) {
  const [previous, setPrevious] = useState(value);
  if (!Object.is(previous, value)) {
    setPrevious(value);
    reset();
  }
}
