
// Adapted from MagicUI Marquee (21st.dev registry pattern), MIT:
// https://github.com/magicuidesign/magicui -- Tailwind classes replaced
// with scoped token CSS (home21.css); behaviour identical: repeated
// tracks, pause on hover, reduced-motion safe via CSS.
import type { ReactNode } from "react";
import "./home21.css";

export default function Marquee({ children, repeat = 3, label }: { children: ReactNode; repeat?: number; label?: string }) {
  return (
    <div className="h21-marquee" role="marquee" aria-label={label}>
      {Array.from({ length: repeat }).map((_, i) => (
        <div className="h21-marquee__track" key={i} aria-hidden={i > 0 || undefined}>
          {children}
        </div>
      ))}
    </div>
  );
}
