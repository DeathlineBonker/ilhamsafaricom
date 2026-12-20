import { useEffect, useId, useRef } from "react";
import { Label } from "../../../../src/components/ui/label";
import { initWysiwyg, type Wysiwyg } from "../wysiwyg";

// ED-41: thin React wrapper over the shared editor core (admin profile)
// for Manage publish surfaces: course, event and quest descriptions.
// ED-36: Portable Text flows both ways — valuePt prefills the editor
// (format/link labels survive edit) and onChange reports the client PT
// so the server validates/stores it instead of re-parsing plain text.
export function WysiwygField(props: {
  value: string;
  valuePt?: string;
  onChange: (text: string, ptJson: string) => void;
  placeholder?: string;
  label?: string;
  /** data-surface for the per-surface editor limit (editor-profiles). */
  surface?: string;
  /** Owner-only copy (Settings description): staff see, never edit.
   *  The editor core is set non-editable; typing/slash/paste stop. */
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const editor = useRef<Wysiwyg | null>(null);
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  const lastPt = useRef(props.valuePt ?? "");
  const fieldId = useId();
  const labelId = useId();

  useEffect(() => {
    if (!ref.current) return;
    ref.current.dataset.wys = "";
    ref.current.dataset.hint = "";
    ref.current.dataset.profile = "admin";
    if (props.surface) ref.current.dataset.surface = props.surface;
    ref.current.dataset.label = props.label ?? "Description";
    ref.current.dataset.placeholder = props.placeholder ?? "Write… type / for commands";
    if (props.valuePt) ref.current.dataset.pt = props.valuePt;
    ref.current.textContent = props.value;
    editor.current = initWysiwyg(ref.current);
    editor.current.editor.setEditable(!props.disabled);
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ text: string; pt: unknown }>).detail;
      const ptJson = JSON.stringify(detail.pt ?? []);
      lastPt.current = ptJson;
      onChange.current(detail.text, ptJson);
    };
    ref.current.addEventListener("wys:input", handler);
    return () => {
      ref.current?.removeEventListener("wys:input", handler);
      editor.current?.destroy();
      editor.current = null;
    };
    // Mount once; external value changes sync below without clobbering typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    editor.current?.editor.setEditable(!props.disabled);
  }, [props.disabled]);

  useEffect(() => {
    if (!editor.current) return;
    // External PT change (switching records) wins; our own echo does not.
    if (props.valuePt && props.valuePt !== lastPt.current) {
      lastPt.current = props.valuePt;
      editor.current.setPortable(props.valuePt);
    } else if (!props.valuePt && editor.current.getText() !== props.value) {
      editor.current.setText(props.value);
    }
  }, [props.value, props.valuePt]);

  return (
    <div role="group" aria-labelledby={props.label ? labelId : undefined}>
      {props.label && (
        <Label
          id={labelId}
          htmlFor={fieldId}
          className="mb-1.5 block"
          onClick={() => { if (!props.disabled) editor.current?.focus(); }}
        >
          {props.label}
        </Label>
      )}
      <div
        ref={ref}
        id={fieldId}
        aria-disabled={props.disabled || undefined}
        className={props.disabled ? "opacity-60" : undefined}
      />
    </div>
  );
}
