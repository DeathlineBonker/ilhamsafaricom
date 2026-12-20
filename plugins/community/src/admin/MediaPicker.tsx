// The ONE cover picker (media R4): upload through the R3 uploader
// only — free URL / hotlink entry is dead. A cover value stored
// before R4 still displays as-is; it can be replaced by uploading
// or cleared with Remove image, never edited as a URL.
import { useId, useState } from "react";
import { Button } from "../../../../src/components/ui/button";
import { Label } from "../../../../src/components/ui/label";
import { uploadImage } from "../media/upload-client";
import { uploadAccept } from "../media/registry";
import { ErrorAlert, mutedClass } from "./window";

export function MediaPicker({
  label,
  value,
  onChange,
  guidance,
  bannerPreview = false,
  square = false,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (url: string) => void;
  /** Ratio/crop guidance shown under the field (course cover, N2). */
  guidance?: string;
  /** Also preview the wide course-page banner crop (N2). */
  bannerPreview?: boolean;
  square?: boolean;
  /** Owner-only copy (Settings cover): staff see, never edit. */
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputId = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={inputId}>{label}</Label>
      {value && (
        <img
          src={value} alt=""
          className={square ? "block aspect-square w-32 rounded-lg object-cover" : "block aspect-video w-full max-w-80 rounded-lg object-cover"}
        />
      )}
      {value && bannerPreview && (
        <>
          <p className={mutedClass}>Course-page banner crop preview</p>
          <img
            src={value} alt=""
            className="block aspect-[31/8] w-full rounded-lg object-cover object-center"
          />
        </>
      )}
      {guidance && <p className={mutedClass}>{guidance}</p>}
      <input
        id={inputId}
        type="file"
        accept={uploadAccept(["image"], true)}
        disabled={busy || disabled}
        aria-label={`Upload ${label.toLowerCase()}`}
        className="text-sm file:mr-3 file:min-h-9 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1 file:text-sm file:font-medium hover:file:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset so re-picking the same file (e.g. after Remove)
          // still fires onChange.
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          setError("");
          uploadImage(file)
            .then(onChange)
            .catch((err) => setError(err instanceof Error ? err.message : "Upload failed."))
            .finally(() => setBusy(false));
        }}
      />
      {value && (
        <Button
          type="button" variant="ghost" size="sm" className="self-start"
          disabled={busy || disabled}
          onClick={() => { setError(""); onChange(""); }}
        >
          Remove cover
        </Button>
      )}
      {busy && <p className={mutedClass} role="status">Uploading…</p>}
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </div>
  );
}
