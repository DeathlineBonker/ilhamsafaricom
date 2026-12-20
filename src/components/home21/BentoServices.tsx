
// Adapted from Aceternity Bento Grid (21st.dev registry pattern), MIT:
// https://ui.aceternity.com -- skewed bento tiles with a header visual
// per tile. Header visuals here are CSS micro-demos of the actual
// service (browser, workflow, dashboard, search, AI chat) instead of
// stock photos. Tailwind classes replaced with scoped token CSS.
import "./home21.css";

export interface BentoService {
  headline: string;
  eyebrow?: string;
  body?: string;
  points: string[];
  ctaLabel?: string;
  ctaUrl?: string;
}

function Demo({ kind, id }: { kind: number; id: boolean }) {
  if (kind % 5 === 0) return (
    <div className="h21-demo" aria-hidden="true">
      <div className="h21-demo__bar"><i /><i /><i /><span className="h21-demo__url">{id ? "bisnismu.com" : "yourbusiness.com"}</span></div>
      <div className="h21-line h21-line--accent" /><div className="h21-line h21-line--w70" /><div className="h21-line h21-line--w50" />
    </div>);
  if (kind % 5 === 1) return (
    <div className="h21-demo" aria-hidden="true"><div className="h21-flow">
      <span className="h21-node">Form</span><span className="h21-arrow">→</span>
      <span className="h21-node">Sheet</span><span className="h21-arrow">→</span>
      <span className="h21-node">WhatsApp</span><span className="h21-arrow">→</span>
      <span className="h21-node">{id ? "Faktur" : "Invoice"}</span>
    </div><div className="h21-line h21-line--w50" /></div>);
  if (kind % 5 === 2) return (
    <div className="h21-demo" aria-hidden="true">
      <div className="h21-check"><b>✓</b> {id ? "MVP tayang" : "MVP live"}</div>
      <div className="h21-check"><b>✓</b> {id ? "Pengguna pertama" : "First users"}</div>
      <div className="h21-check"><b>✓</b> {id ? "Umpan balik" : "Feedback loop"}</div>
    </div>);
  if (kind % 5 === 3) return (
    <div className="h21-demo" aria-hidden="true"><div className="h21-bars">
      {[35, 55, 45, 75, 65, 95].map((h, i) => <i key={i} style={{ height: `${h}%`, animationDelay: `${i * 0.15}s` }} />)}
    </div></div>);
  return (
    <div className="h21-demo" aria-hidden="true"><div className="h21-chat">
      <span className="h21-bubble">{id ? "Buatkan laporan minggu ini?" : "Draft this week's report?"}</span>
      <span className="h21-bubble h21-bubble--me">{id ? "Selesai — terkirim ke sheet ✓" : "Done — sent to your sheet ✓"}</span>
    </div></div>);
}

export default function BentoServices({ services, locale }: { services: BentoService[]; locale?: string }) {
  return (
    <div className="h21-bento">
      {services.map((s, i) => (
        <article key={s.headline} className={`h21-tile${i === 0 ? " h21-tile--wide" : ""}${i === services.length - 1 && services.length > 2 ? " h21-tile--night" : ""}`}>
          <Demo kind={i} id={locale === "id"} />
          {s.eyebrow && <p className="eyebrow">{s.eyebrow}</p>}
          <h3>{s.headline}</h3>
          {s.body && <p>{s.body}</p>}
          {s.points.length > 0 && <ul>{s.points.map((pt) => <li key={pt}>{pt}</li>)}</ul>}
          {s.ctaLabel && s.ctaUrl && <a className="h21-cta" href={s.ctaUrl}>{s.ctaLabel} <span aria-hidden="true">→</span></a>}
        </article>
      ))}
    </div>
  );
}
