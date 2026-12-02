import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";

import type { ApiClient } from "../../api/client";
import { useApi } from "../../api/ApiProvider";
import type { ConversationDetail, ConversationOut, MessageOut } from "../../api/types";
import { sessionIdOf, type SessionQueryKey, sessionQueryKey } from "../../session/queryKeys";
import { useSession } from "../../session/SessionProvider";
import { useSessionMutation } from "../../session/useSessionMutation";
import { mergeMessages } from "./history";

export const conversationKeys = {
  /** The list, and the prefix of every conversation of the session. */
  all: (sessionId: string) => sessionQueryKey(sessionId, "conversations"),
  detail: (sessionId: string, id: string) => sessionQueryKey(sessionId, "conversations", id),
};

const path = (id: string) => `/agent/conversations/${encodeURIComponent(id)}`;

/** GET /agent/conversations: newest activity first (backend order). */
export function useConversations() {
  const api = useApi();
  const { sessionId } = useSession();
  return useQuery({
    queryKey: conversationKeys.all(sessionId),
    queryFn: ({ queryKey, signal }) =>
      api.request<ConversationOut[]>("/agent/conversations", { sessionId: sessionIdOf(queryKey), signal }),
  });
}

/** The newest 200 rows, joined with any older ones already loaded. */
async function loadConversation(
  api: ApiClient,
  queryClient: QueryClient,
  queryKey: SessionQueryKey,
  id: string,
  signal: AbortSignal,
): Promise<ConversationDetail> {
  const fresh = await api.request<ConversationDetail>(path(id), { sessionId: sessionIdOf(queryKey), signal });
  const known = queryClient.getQueryData<ConversationDetail>(queryKey)?.messages ?? [];
  return { ...fresh, messages: mergeMessages(known, fresh.messages) };
}

export function useConversation(id: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { sessionId } = useSession();
  return useQuery({
    queryKey: conversationKeys.detail(sessionId, id ?? ""),
    queryFn: ({ queryKey, signal }) => loadConversation(api, queryClient, queryKey, id ?? "", signal),
    enabled: id !== null,
  });
}

interface RefreshTools {
  api: ApiClient;
  queryClient: QueryClient;
  isCurrentSession: (id: string) => boolean;
}

/**
 * Loads a conversation and the list again after a turn. Never rejects: if it fails, the chat shows
 * the load error with its own retry.
 */
export async function refreshConversation(
  { api, queryClient, isCurrentSession }: RefreshTools,
  sessionId: string,
  id: string | null,
) {
  const list = queryClient.invalidateQueries({ queryKey: conversationKeys.all(sessionId), exact: true });
  if (id !== null) {
    const queryKey = conversationKeys.detail(sessionId, id);
    // A load that started before the turn ended would miss its messages.
    await queryClient.cancelQueries({ queryKey, exact: true });
    if (!isCurrentSession(sessionId)) return; // switched while waiting: load nothing for the old session
    await queryClient
      .fetchQuery({ queryKey, queryFn: ({ signal }) => loadConversation(api, queryClient, queryKey, id, signal), staleTime: 0 })
      .catch(() => undefined);
  }
  await list;
}

/** GET …/messages?before_seq: one page of older messages, joined into the conversation. */
export function useLoadOlder(id: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useSessionMutation<MessageOut[], number>({
    mutationFn: (beforeSeq, { sessionId }) =>
      api.request<MessageOut[]>(`${path(id)}/messages`, { query: { before_seq: beforeSeq, limit: 100 }, sessionId }),
    onSuccess: (older, _beforeSeq, { sessionId }) => {
      queryClient.setQueryData<ConversationDetail>(conversationKeys.detail(sessionId, id), (current) =>
        current ? { ...current, messages: mergeMessages(older, current.messages) } : current,
      );
    },
  });
}
