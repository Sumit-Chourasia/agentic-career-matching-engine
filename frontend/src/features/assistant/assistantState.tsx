import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useRef, useState } from "react";

import { useApi } from "../../api/ApiProvider";
import { TIMEOUTS } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { AgentReply, ConversationOut } from "../../api/types";
import { useSession } from "../../session/SessionProvider";
import { type SessionMutationResult, useSessionMutation } from "../../session/useSessionMutation";
import { resumeKeys } from "../resumes/resumeQueries";
import { conversationKeys, refreshConversation } from "./assistantQueries";

export interface SendInput {
  /** Identifies this attempt, so a late answer cannot change a newer state. */
  attempt: number;
  /** null: the first message of a new conversation. */
  conversationId: string | null;
  message: string;
  resumeId: string | null;
  /** Newest message number when this was sent. */
  afterSeq: number;
}

interface AssistantState {
  sessionId: string;
  /** The open conversation; null is the "new conversation" screen. */
  openId: string | null;
  /** Unsent text per conversation ("new" for the new one). */
  drafts: Record<string, string>;
  /** Resume picked for the next message, per conversation. */
  resumeChoices: Record<string, string | null>;
  attempt: number | null;
}

const blank = (sessionId: string): AssistantState => ({
  sessionId,
  openId: null,
  drafts: {},
  resumeChoices: {},
  attempt: null,
});

export const draftKey = (id: string | null) => id ?? "new";

interface AssistantContextValue {
  openId: string | null;
  open: (id: string | null) => void;
  draft: string;
  setDraft: (text: string) => void;
  /** undefined: the user has not picked one for this conversation. */
  resumeChoice: string | null | undefined;
  chooseResume: (id: string | null) => void;
  send: SessionMutationResult<AgentReply, SendInput>;
  submit: (message: string, resumeId: string | null, afterSeq: number) => void;
  deletion: SessionMutationResult<void, ConversationOut>;
}

const AssistantContext = createContext<AssistantContextValue | null>(null);

/**
 * The assistant's state, kept above the pages: the user can open a job while a reply is being
 * written and come back to it. It is stamped with its session and starts blank after a switch.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { sessionId, isCurrentSession } = useSession();
  const tools = { api, queryClient, isCurrentSession };
  const [stored, setStored] = useState(() => blank(sessionId));
  if (stored.sessionId !== sessionId) setStored(blank(sessionId));
  const state = stored.sessionId === sessionId ? stored : blank(sessionId);
  const attempts = useRef(0);

  /** Changes the state only if it still belongs to the given session. */
  const update = (owner: string, change: (s: AssistantState) => AssistantState) =>
    setStored((s) => (s.sessionId === owner ? change(s) : s));

  const send = useSessionMutation<AgentReply, SendInput>({
    mutationFn: ({ conversationId, message, resumeId }, context) =>
      conversationId === null
        ? // Creates the conversation only if the message can be handled.
          api.request<AgentReply>("/agent/chat", {
            method: "POST",
            json: { message, resume_id: resumeId },
            timeoutMs: TIMEOUTS.long,
            sessionId: context.sessionId,
          })
        : api.request<AgentReply>(`/agent/conversations/${encodeURIComponent(conversationId)}/messages`, {
            method: "POST",
            json: { message, resume_id: resumeId },
            timeoutMs: TIMEOUTS.long,
            sessionId: context.sessionId,
          }),
    onSuccess: async (reply, input, context) => {
      await refreshConversation(tools, context.sessionId, reply.conversation_id);
      update(context.sessionId, (s) => {
        if (s.attempt !== input.attempt) return s;
        const from = draftKey(input.conversationId);
        const drafts = { ...s.drafts, [from]: "" };
        // The AI failed half-way: give the text back, in the conversation that now exists.
        if (reply.stopped_reason === "model_error") drafts[reply.conversation_id] = input.message;
        const resumeChoices = { ...s.resumeChoices };
        delete resumeChoices[from]; // the conversation now has it
        const follow = input.conversationId === null && s.openId === null;
        return { ...s, drafts, resumeChoices, attempt: null, openId: follow ? reply.conversation_id : s.openId };
      });
    },
    // The typed text stays in `drafts`. The server may have saved the message, so load it again.
    onError: async (error, input, context) => {
      if (error instanceof ApiError && error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: resumeKeys.list(context.sessionId), exact: true });
      }
      await refreshConversation(tools, context.sessionId, input.conversationId);
    },
  });

  const deletion = useSessionMutation<void, ConversationOut>({
    mutationFn: (c, context) =>
      api.request<void>(`/agent/conversations/${encodeURIComponent(c.id)}`, {
        method: "DELETE",
        sessionId: context.sessionId,
      }),
    onSuccess: (_none, c, context) => forget(c.id, context.sessionId),
    onError: (error, c, context) =>
      error instanceof ApiError && error.status === 404 ? forget(c.id, context.sessionId) : undefined,
  });

  function forget(id: string, owner: string) {
    update(owner, (s) => {
      const drafts = { ...s.drafts };
      delete drafts[id];
      return { ...s, drafts, openId: s.openId === id ? null : s.openId };
    });
    queryClient.removeQueries({ queryKey: conversationKeys.detail(owner, id) });
    return queryClient.invalidateQueries({ queryKey: conversationKeys.all(owner), exact: true });
  }

  const key = draftKey(state.openId);
  const value: AssistantContextValue = {
    openId: state.openId,
    open: (id) => update(sessionId, (s) => ({ ...s, openId: id })),
    draft: state.drafts[key] ?? "",
    setDraft: (text) => update(sessionId, (s) => ({ ...s, drafts: { ...s.drafts, [key]: text } })),
    resumeChoice: state.resumeChoices[key],
    chooseResume: (id) => update(sessionId, (s) => ({ ...s, resumeChoices: { ...s.resumeChoices, [key]: id } })),
    send,
    submit: (message, resumeId, afterSeq) => {
      if (send.isPending) return;
      attempts.current += 1;
      const attempt = attempts.current;
      update(sessionId, (s) => ({ ...s, attempt }));
      send.mutate({ attempt, conversationId: state.openId, message, resumeId, afterSeq });
    },
    deletion,
  };
  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}

export function useAssistant(): AssistantContextValue {
  const value = useContext(AssistantContext);
  if (!value) throw new Error("useAssistant must be used inside <AssistantProvider>");
  return value;
}
