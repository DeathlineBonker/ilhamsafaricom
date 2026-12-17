// Image field: upload to R2 via the site API, or paste a URL.
import { useState } from "react";
import { uploadImage } from "../media/upload-client";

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
      <input value={value} placeholder="https://… or upload below" onChange={(e) => onChange(e.target.value)} />
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        disabled={busy}
        style={{ marginTop: 8 }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setBusy(true);
          setError("");
          uploadImage(file)
            .then(onChange)
            .catch((err) => setError(err instanceof Error ? err.message : "Upload failed."))
            .finally(() => setBusy(false));
        }}
      />
      {busy && <p className="cm-muted">Uploading…</p>}
      {error && <p className="cm-error">{error}</p>}
    </div>
  );
}
