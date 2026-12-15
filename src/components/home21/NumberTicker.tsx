
// Adapted from MagicUI Number Ticker (21st.dev registry pattern), MIT:
// https://github.com/magicuidesign/magicui -- counts up when scrolled
// into view. SSR renders the real value (no fake zero for no-JS/SEO);
// reduced-motion users keep the final value.
import { useEffect, useRef } from "react";
import "./home21.css";

export default function NumberTicker({ value, locale = "en" }: { value: number; locale?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || value <= 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const fmt = new Intl.NumberFormat(locale === "id" ? "id-ID" : "en-US");
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      const start = performance.now();
      const tick = (now: number) => {
        const p = Math.min(1, (now - start) / 1200);
        el.textContent = fmt.format(Math.round(value * (1 - Math.pow(1 - p, 3))));
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, [value, locale]);
  return <span ref={ref} className="h21-ticker">{new Intl.NumberFormat(locale === "id" ? "id-ID" : "en-US").format(value)}</span>;
}
