// The ONE cover picker (media R4): upload through the R3 uploader
// only — free URL / hotlink entry is dead. A cover value stored
// before R4 still displays as-is; it can be replaced by uploading
// or cleared with Remove cover, never edited as a URL.
import { useState } from "react";
import { uploadImage } from "../media/upload-client";
import { uploadAccept } from "../media/registry";

export function MediaPicker({
  label,
  value,
  onChange,
  guidance,
  bannerPreview = false,
}: {
  label: string;
  value: string;
  onChange: (url: string) => void;
  /** Ratio/crop guidance shown under the field (course cover, N2). */
  guidance?: string;
  /** Also preview the wide course-page banner crop (N2). */
  bannerPreview?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div>
      <label>{label}</label>
      {value && <img src={value} alt="" style={{ maxWidth: 320, width: "100%", aspectRatio: "16 / 9", objectFit: "cover", borderRadius: 8, display: "block", marginBottom: 8 }} />}
      {value && bannerPreview && (
        <>
          <p className="cm-muted" style={{ margin: "0 0 4px" }}>Course-page banner crop preview</p>
          <img src={value} alt="" style={{ width: "100%", aspectRatio: "31 / 8", objectFit: "cover", objectPosition: "center", borderRadius: 8, display: "block", marginBottom: 8 }} />
        </>
      )}
      {guidance && <p className="cm-muted">{guidance}</p>}
      <input
        type="file"
        accept={uploadAccept(["image"], true)}
        disabled={busy}
        aria-label={`Upload ${label.toLowerCase()}`}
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
        <button type="button" className="cm-ghost" disabled={busy} style={{ marginTop: 8 }}
          onClick={() => { setError(""); onChange(""); }}>
          Remove cover
        </button>
      )}
      {busy && <p className="cm-muted">Uploading…</p>}
      {error && <p className="cm-error">{error}</p>}
    </div>
  );
}
