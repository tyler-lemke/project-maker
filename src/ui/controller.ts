import { useEffect, useReducer, useRef, type Dispatch } from "react";
import type { Action, Effect, UiState } from "./state.js";

export type EffectHandlers = {
  [T in Effect["type"]]?: (effect: Extract<Effect, { type: T }>) => void;
};
/**
 * Runs each requested effect exactly once per unique id. A render, a remount
 * or a repeated effect pass can never run one twice, because the ids already
 * run are remembered here and not in React state.
 */
export function createEffectRunner(handlers: () => EffectHandlers) {
  const seen = new Set<number>();
  return {
    run(effects: readonly Effect[]): number[] {
      const ran: number[] = [];
      for (const effect of effects) {
        if (seen.has(effect.id)) continue;
        seen.add(effect.id);
        ran.push(effect.id);
        const handler = handlers()[effect.type] as
          ((e: Effect) => void) | undefined;
        handler?.(effect);
      }
      return ran;
    },
  };
}

/** State owner for the workbench; effects run outside reducer and render. */
export function useWorkbenchState(
  reduce: (state: UiState, action: Action) => UiState,
  initial: UiState,
  handlers: EffectHandlers,
): [UiState, Dispatch<Action>] {
  const [state, dispatch] = useReducer(reduce, initial);
  const latest = useRef(handlers);
  latest.current = handlers;
  const runner = useRef(createEffectRunner(() => latest.current));
  useEffect(() => {
    if (!state.effects.length) return;
    const ran = runner.current.run(state.effects);
    if (ran.length) dispatch({ type: "ack", ids: ran });
  }, [state.effects]);
  return [state, dispatch];
}
