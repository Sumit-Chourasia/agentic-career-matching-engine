import * as Dialog from "@radix-ui/react-dialog";
import { Copy, KeyRound, RotateCcw, X } from "lucide-react";
import { type FormEvent, useState } from "react";

import { InvalidSessionIdError } from "../../session/sessionStore";
import { useSession } from "../../session/SessionProvider";

/**
 * Lets the user copy their session key (to continue on another browser), import one, or start
 * over. The key is masked on screen and never placed in the URL. The copy explains plainly that
 * this is not an account or a password-protected login.
 */
export function SessionDialog() {
  const { sessionId, persistent, replaceSession, startNewSession } = useSession();
  const [open, setOpen] = useState(false);
  const [importValue, setImportValue] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);

  function reset() {
    setImportValue("");
    setImportError(null);
    setNotice(null);
    setConfirmingReset(false);
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(sessionId);
      setNotice("Session key copied.");
    } catch {
      setNotice("Copy failed: your browser blocked clipboard access.");
    }
  }

  function onImport(event: FormEvent) {
    event.preventDefault();
    try {
      replaceSession(importValue);
      setImportValue("");
      setImportError(null);
      setNotice("Switched to the imported session.");
    } catch (error) {
      setImportError(error instanceof InvalidSessionIdError ? error.message : "Could not switch session.");
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <Dialog.Trigger className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
        <KeyRound className="h-4 w-4" aria-hidden="true" />
        Session
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-slate-900/40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 w-[min(92vw,30rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl bg-white p-6 shadow-xl focus:outline-none">
          <div className="flex items-start justify-between">
            <Dialog.Title className="text-lg font-semibold text-slate-900">Your session</Dialog.Title>
            <Dialog.Close className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
              <X className="h-4 w-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-2 text-sm text-slate-600">
            Your resumes and conversations are linked to an anonymous session key stored in this browser. Anyone
            with the key can see that data, so treat it like a password. This is not an account: there is no
            login and no recovery if the key is lost.
          </Dialog.Description>
          {!persistent && (
            <p className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-800">
              Browser storage is unavailable, so this session lasts only until the tab is closed.
            </p>
          )}

          <div className="mt-4 flex items-center gap-2 rounded-lg bg-slate-50 p-3">
            <code className="flex-1 truncate text-xs text-slate-700" aria-label="Session key (masked)">
              {sessionId.slice(0, 4)}…{sessionId.slice(-4)}
            </code>
            <button
              type="button"
              onClick={() => void copyKey()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-100"
            >
              <Copy className="h-3 w-3" aria-hidden="true" /> Copy key
            </button>
          </div>

          <form onSubmit={onImport} className="mt-4 space-y-2">
            <label htmlFor="session-import" className="block text-sm font-medium text-slate-800">
              Continue an existing session
            </label>
            <div className="flex gap-2">
              <input
                id="session-import"
                type="password"
                autoComplete="off"
                value={importValue}
                onChange={(e) => setImportValue(e.target.value)}
                placeholder="Paste a session key"
                aria-invalid={importError !== null}
                aria-describedby={importError ? "session-import-error" : undefined}
                className="flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
              />
              <button
                type="submit"
                disabled={!importValue.trim()}
                className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Switch
              </button>
            </div>
            {importError && (
              <p id="session-import-error" role="alert" className="text-xs text-red-700">
                {importError}
              </p>
            )}
          </form>

          <div className="mt-5 border-t border-slate-200 pt-4">
            {!confirmingReset ? (
              <button
                type="button"
                onClick={() => setConfirmingReset(true)}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-red-700 hover:underline"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> Start a new session
              </button>
            ) : (
              <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3">
                <p className="text-sm text-red-800">
                  Your current resumes and conversations will no longer be visible in this browser unless you saved
                  the key. Continue?
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      startNewSession();
                      setConfirmingReset(false);
                      setNotice("Started a new session.");
                    }}
                    className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700"
                  >
                    Start new session
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingReset(false)}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
          {notice && (
            <p role="status" className="mt-3 text-xs text-slate-600">
              {notice}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
