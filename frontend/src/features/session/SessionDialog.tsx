import { Copy, KeyRound, RotateCcw } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Dialog, DialogContent, DialogTrigger } from "../../components/ui/Dialog";
import { Field, Input } from "../../components/ui/Input";
import { Tooltip } from "../../components/ui/Tooltip";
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
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <Tooltip content="Copy, import or reset your anonymous session key" side="bottom">
        <DialogTrigger asChild>
          {/* aria-label keeps the name when the text label is hidden on small screens. */}
          <Button variant="secondary" size="sm" aria-label="Session">
            <KeyRound aria-hidden="true" />
            <span className="hidden sm:inline">Session</span>
          </Button>
        </DialogTrigger>
      </Tooltip>
      <DialogContent
        title="Your session"
        description="Your resumes and conversations are linked to an anonymous session key stored in this browser. Anyone with the key can see that data, so treat it like a password. This is not an account: there is no login and no recovery if the key is lost."
      >
        {!persistent && (
          <p className="mt-3 rounded-control border border-warning-200 bg-warning-50 p-3 text-sm text-warning-700">
            Browser storage is unavailable, so this session lasts only until the tab is closed.
          </p>
        )}

        <div className="mt-5 flex items-center gap-3 rounded-control border border-line bg-surface-muted p-3">
          <code className="flex-1 truncate font-mono text-sm text-ink-700" aria-label="Session key (masked)">
            {sessionId.slice(0, 4)}…{sessionId.slice(-4)}
          </code>
          <Button variant="secondary" size="sm" onClick={() => void copyKey()}>
            <Copy aria-hidden="true" /> Copy key
          </Button>
        </div>

        <form onSubmit={onImport} className="mt-5">
          <Field label="Continue an existing session" error={importError}>
            {(control) => (
              <div className="flex gap-2">
                <Input
                  {...control}
                  type="password"
                  autoComplete="off"
                  value={importValue}
                  onChange={(e) => setImportValue(e.target.value)}
                  placeholder="Paste a session key"
                  className="flex-1"
                />
                <Button type="submit" disabled={!importValue.trim()}>
                  Switch
                </Button>
              </div>
            )}
          </Field>
        </form>

        <div className="mt-6 border-t border-line pt-5">
          {!confirmingReset ? (
            <Button variant="danger-ghost" size="sm" className="-ml-3" onClick={() => setConfirmingReset(true)}>
              <RotateCcw aria-hidden="true" /> Start a new session
            </Button>
          ) : (
            <div className="space-y-3 rounded-control border border-danger-200 bg-danger-50 p-4">
              <p className="text-sm text-danger-700">
                Your current resumes and conversations will no longer be visible in this browser unless you saved
                the key. Continue?
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    startNewSession();
                    setConfirmingReset(false);
                    setNotice("Started a new session.");
                  }}
                >
                  Start new session
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setConfirmingReset(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
        {notice && (
          <p role="status" className="mt-4 text-sm text-fg-muted">
            {notice}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
