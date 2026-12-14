import { useState } from "react";

/**
 * A number that changes each time `value` is a new one (a fresh result from the server, though it says the same), to
 * key what should play again: a refusal's nudge. Compared as it renders, as React has state follow a prop.
 */
export function useRenewed(value: unknown): number {
  const [last, setLast] = useState(value);
  const [count, setCount] = useState(0);
  if (value !== last) {
    setLast(value);
    setCount(count + 1);
  }
  return count;
}
