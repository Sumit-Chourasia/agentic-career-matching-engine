import { FileText, UploadCloud, X } from "lucide-react";
import { type DragEvent, useId, useState } from "react";

import { Button, buttonClasses } from "../../components/ui/Button";
import { cx } from "../../components/ui/cx";
import { ACCEPT_ATTRIBUTE, formatBytes, MAX_RESUME_BYTES } from "./uploadRules";

interface ResumeDropzoneProps {
  /** Called with the files the user picked or dropped (validation is the caller's job). */
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** Id of an error message to link to the input, if there is one. */
  errorId?: string;
}

/**
 * Drag-and-drop area plus a real <input type="file">. The input is visually hidden but stays
 * focusable; its visible label ("Browse files") shows the focus ring, so keyboard and screen
 * reader users get the native file picker. Dragging is an extra for pointer users.
 */
export function ResumeDropzone({ onFiles, disabled = false, errorId }: ResumeDropzoneProps) {
  const inputId = useId();
  const hintId = useId();
  const [dragging, setDragging] = useState(false);

  const onDragOver = (event: DragEvent) => {
    event.preventDefault(); // allows dropping
    if (!disabled) setDragging(true);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) onFiles(files);
  };

  return (
    <div
      data-testid="resume-dropzone"
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={cx(
        "flex flex-col items-center rounded-card border-2 border-dashed px-6 py-8 text-center transition-colors",
        dragging ? "border-brand-500 bg-brand-50" : "border-line-strong bg-surface-muted/50",
        disabled && "opacity-60",
      )}
    >
      <UploadCloud className={cx("size-9", dragging ? "text-brand-600" : "text-fg-subtle")} aria-hidden="true" />
      <p className="mt-3 text-sm font-medium text-fg">Drag and drop your resume here</p>
      <p className="mt-0.5 text-xs text-fg-subtle">or</p>
      <input
        id={inputId}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        disabled={disabled}
        aria-describedby={[hintId, errorId].filter(Boolean).join(" ")}
        className="peer sr-only"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = ""; // so choosing the same file again still fires onChange
          if (files.length > 0) onFiles(files);
        }}
      />
      <label
        htmlFor={inputId}
        className={buttonClasses({
          variant: "secondary",
          size: "sm",
          className: cx(
            "mt-2 cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
            disabled && "pointer-events-none",
          ),
        })}
      >
        Browse files
      </label>
      <p id={hintId} className="mt-3 text-xs text-fg-subtle">
        PDF or TXT, up to {formatBytes(MAX_RESUME_BYTES)}. PDFs must contain selectable text (scanned images can't be read).
      </p>
    </div>
  );
}

/** The chosen file, with a way to remove it before uploading. */
export function SelectedFile({ file, onRemove, disabled = false }: { file: File; onRemove: () => void; disabled?: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-control border border-line bg-surface p-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
        <FileText className="size-4.5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-fg" title={file.name}>
          {file.name}
        </p>
        <p className="text-xs text-fg-muted">{formatBytes(file.size)}</p>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${file.name}`} onClick={onRemove} disabled={disabled}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
