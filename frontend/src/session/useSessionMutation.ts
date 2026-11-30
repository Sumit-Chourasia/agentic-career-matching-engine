import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import { useSession } from "./SessionProvider";

/** What every session mutation callback receives: the session the mutation was STARTED in. */
export interface SessionMutationContext {
  sessionId: string;
}

export interface SessionMutationOptions<TData, TInput> {
  /** Send the request with `api.request(path, { method, sessionId })` -- never the store's current id. */
  mutationFn: (input: TInput, context: SessionMutationContext) => Promise<TData>;
  /**
   * Cache writes and invalidations go here, keyed by `sessionQueryKey(context.sessionId, ...)`.
   * Skipped if the user has switched session since the mutation started. Return a promise (e.g.
   * from invalidateQueries) to keep the mutation pending until it settles.
   */
  onSuccess?: (data: TData, input: TInput, context: SessionMutationContext) => unknown;
  /** Skipped if the user has switched session since the mutation started. */
  onError?: (error: Error, input: TInput, context: SessionMutationContext) => unknown;
  /** Skipped if the user has switched session since the mutation started. */
  onSettled?: (data: TData | undefined, error: Error | null, input: TInput, context: SessionMutationContext) => unknown;
}

type Status = "idle" | "pending" | "success" | "error";

export interface SessionMutationResult<TData, TInput> {
  /** Starts the mutation in the session currently on screen. */
  mutate: (input: TInput) => void;
  reset: () => void;
  status: Status;
  isIdle: boolean;
  isPending: boolean;
  isSuccess: boolean;
  isError: boolean;
  data: TData | undefined;
  error: Error | null;
  /** The input of the latest mutation, e.g. to show which file is uploading. */
  input: TInput | undefined;
}

interface Scoped<TInput> {
  input: TInput;
  sessionId: string;
}

/**
 * useMutation for session-scoped writes. Requests cannot leak across a session switch:
 *   - the session id is captured when `mutate` is called and sent explicitly as X-Session-ID;
 *   - onSuccess / onError / onSettled are skipped once that session is no longer current, so a
 *     late response can never write to the cache or trigger invalidations after a switch;
 *   - the returned state reads as idle for a mutation started in another session, and the
 *     observer is reset so a late result is never rendered in the new session's UI.
 * The request itself still completes on the server (it may already have been accepted there);
 * only its effects in this browser are dropped. mutateAsync is deliberately not exposed: code
 * after an `await` would bypass the session check.
 */
export function useSessionMutation<TData, TInput = void>(
  options: SessionMutationOptions<TData, TInput>,
): SessionMutationResult<TData, TInput> {
  const { sessionId, isCurrentSession } = useSession();
  const { mutationFn, onSuccess, onError, onSettled } = options;

  const mutation = useMutation<TData, Error, Scoped<TInput>>({
    mutationFn: ({ input, sessionId: sid }) => mutationFn(input, { sessionId: sid }),
    onSuccess: (data, { input, sessionId: sid }) =>
      isCurrentSession(sid) ? onSuccess?.(data, input, { sessionId: sid }) : undefined,
    onError: (error, { input, sessionId: sid }) =>
      isCurrentSession(sid) ? onError?.(error, input, { sessionId: sid }) : undefined,
    onSettled: (data, error, { input, sessionId: sid }) =>
      isCurrentSession(sid) ? onSettled?.(data, error, input, { sessionId: sid }) : undefined,
  });

  const { mutate: rawMutate, reset } = mutation;
  const startedIn = mutation.variables?.sessionId;
  const foreign = startedIn !== undefined && startedIn !== sessionId;

  // Detach from a mutation that belongs to a previous session, so its late result never arrives.
  useEffect(() => {
    if (foreign) reset();
  }, [foreign, reset]);

  const mutate = useCallback((input: TInput) => rawMutate({ input, sessionId }), [rawMutate, sessionId]);

  if (foreign) {
    return {
      mutate,
      reset,
      status: "idle",
      isIdle: true,
      isPending: false,
      isSuccess: false,
      isError: false,
      data: undefined,
      error: null,
      input: undefined,
    };
  }
  return {
    mutate,
    reset,
    status: mutation.status,
    isIdle: mutation.isIdle,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    isError: mutation.isError,
    data: mutation.data,
    error: mutation.error,
    input: mutation.variables?.input,
  };
}
