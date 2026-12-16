import { useEffect, useRef } from "react";
import { initWysiwyg, type Wysiwyg } from "../wysiwyg";

// React wrapper over the shared WYSIWYG editor (same slash popup inside
// the input, realtime embeds) for admin publish surfaces: course, event
// and quest descriptions. Value is the plain-text body format.
export function WysiwygField(props: {
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const editor = useRef<Wysiwyg | null>(null);
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;

  useEffect(() => {
    if (!ref.current) return;
    ref.current.dataset.wys = "";
    ref.current.dataset.hint = "";
    ref.current.dataset.profile = "admin";
    ref.current.dataset.label = props.label ?? "Description";
    ref.current.dataset.placeholder = props.placeholder ?? "Write… type / for commands";
    ref.current.textContent = props.value;
    editor.current = initWysiwyg(ref.current);
    const handler = (e: Event) =>
      onChange.current((e as CustomEvent<{ text: string }>).detail.text);
    ref.current.addEventListener("wys:input", handler);
    return () => ref.current?.removeEventListener("wys:input", handler);
    // Mount once; external value changes sync below without clobbering typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (editor.current && editor.current.getText() !== props.value) {
      editor.current.setText(props.value);
    }
  }, [props.value]);

  return <div ref={ref} />;
}
