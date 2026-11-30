import { QueryClientProvider, useMutation, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { createQueryClient } from "./queryClient";

function wrapperFor(client = createQueryClient()) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("createQueryClient", () => {
  it("never retries mutations", async () => {
    const mutationFn = vi.fn().mockRejectedValue(new Error("server error"));
    const { result } = renderHook(() => useMutation({ mutationFn }), { wrapper: wrapperFor() });
    await act(async () => {
      await result.current.mutateAsync(undefined).catch(() => undefined);
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(mutationFn).toHaveBeenCalledTimes(1); // no automatic retry
  });

  it("does not add a second retry layer on queries (GET retries live in the API client)", async () => {
    const queryFn = vi.fn().mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useQuery({ queryKey: ["x"], queryFn }), { wrapper: wrapperFor() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("supports invalidation", async () => {
    const client = createQueryClient();
    let version = 0;
    const queryFn = vi.fn(async () => ++version);
    const { result } = renderHook(() => useQuery({ queryKey: ["v"], queryFn }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.data).toBe(1));
    await act(() => client.invalidateQueries({ queryKey: ["v"] }));
    await waitFor(() => expect(result.current.data).toBe(2));
  });
});
