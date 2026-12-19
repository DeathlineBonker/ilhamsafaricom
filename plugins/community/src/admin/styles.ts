// Dashboard design system (UI/UX refactor, antislop audit 12 Dec 2026).
// Operate mode (Impeccable): scanability, consistency, earned familiarity.
// Stage 6: no editor below a list at any nesting level; levels replace
// window content with Back. Dial ENERGY 1 / RHYTHM 1 / MOTION 1. Hierarchy from
// type scale (12/13/15/20) and spacing (4/8/12/16/24/32); whitespace is the
// structure; one accent (dried sage) for primary actions and live status.
// Brand colors, light+dark via light-dark(); text inherits the admin theme
// so the panel stays readable inside EmDash admin either way.
import richBodyCss from "../../../../src/styles/rich-body.css?raw";
import { DIALOG_SHEET_CSS } from "../dialog";

export const css = `
.cm-root{
  /* C6: alias to theme.css --color-* (values identical); literal
     fallback kept for contexts where theme.css is not loaded. */
  --cm-paper:var(--color-bg,light-dark(#FBF9F5,#181816));
  --cm-linen:var(--color-surface,light-dark(#F4F0E8,#23221E));
  --cm-ink:var(--color-text,light-dark(#1C1A18,#EAE6DF));
  --cm-graphite:var(--color-text-secondary,light-dark(#5E5953,#B8B2A6));
  --cm-hairline:var(--color-border,light-dark(#E3DDD3,#2E2C27));
  --cm-sage:var(--color-brand,light-dark(#3F5244,#7C9282));
  --cm-sage-ink:var(--color-on-brand,light-dark(#FBF9F5,#181816));
  --cm-danger:var(--color-danger,light-dark(#c0392b,#e5735f));
  --cm-danger-solid:var(--color-danger-solid,var(--color-danger));
  --cm-on-danger:var(--color-on-danger,#fff);
  /* Canonical scale aliases (tokens.css); literal fallbacks for the
     EmDash-admin host, which does not load the site tokens. */
  --cm-radius-btn:var(--radius-btn,8px);--cm-radius-input:var(--radius-input,10px);--cm-radius-card:var(--radius-card,14px);
  /* One motion token (Manage focused): every entrance/fold uses it,
     so reduced-motion and timing stay a single decision. */
  --cm-anim:200ms ease-out;
  width:100%;max-width:1120px;margin:0 auto;padding:4px 0 64px;font-size:15px;line-height:1.5;overflow-x:clip;
}
/* Manage workspace only (not the EmDash CMS panel sharing .cm-root):
   wider measure so the sidebar + content stop crowding each other. */
.cm-root.cm-root--manage{max-width:1440px}
.cm-root h1{font-size:20px;font-weight:650;margin:0 0 4px;letter-spacing:-.01em}
.cm-muted{color:var(--cm-graphite);font-size:13px;margin:0}
.cm-skeleton{display:flex;flex-direction:column;gap:12px;padding:28px 0;width:100%;box-sizing:border-box}
.cm-skeleton__bar{display:block;width:100%;box-sizing:border-box;height:14px;border-radius:7px;background:var(--cm-linen);animation:cm-pulse 1.4s ease-in-out infinite}
.cm-skeleton__bar--title{width:38%;height:20px}
.cm-skeleton__bar--short{width:62%}
.cm-skeleton__card{display:block;width:100%;box-sizing:border-box;height:120px;border-radius:14px;border:1px solid var(--cm-hairline);background:var(--cm-linen);opacity:.55;animation:cm-pulse 1.4s ease-in-out infinite}
@keyframes cm-pulse{0%,100%{opacity:.45}50%{opacity:.9}}
@media (prefers-reduced-motion:reduce){.cm-skeleton__bar,.cm-skeleton__card{animation:none}}
.cm-root a:not([data-manage-ds] *){color:var(--cm-sage);text-decoration:none}
.cm-root a:not([data-manage-ds] *):hover{text-decoration:underline}
.cm-card{border:1px solid var(--cm-hairline);border-radius:var(--cm-radius-card);padding:20px;margin-top:20px;max-width:100%;box-sizing:border-box;background:light-dark(rgba(244,240,232,.35),rgba(35,34,30,.35))}
.cm-card>strong,.cm-section-head h2{font-size:16px;font-weight:650;margin:0}
.cm-section-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px}
.cm-section-head .cm-muted{font-weight:400}
.cm-empty{color:var(--cm-graphite);font-size:14px;padding:28px 0 12px;margin:0}
.cm-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:16px 10px;margin:0 -10px;border-radius:10px;border-bottom:1px solid var(--cm-hairline)}
.cm-row:last-of-type{border-bottom:0}
.cm-row-main{min-width:0;flex:1}
.cm-row-title{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;font-size:15px;font-weight:600;overflow-wrap:anywhere}
.cm-row-title-text{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;min-width:0}
.cm-row-title .cm-badge{margin-top:1px;flex:none}
.cm-row-meta{color:var(--cm-graphite);font-size:13px;margin-top:4px;padding-left:0;line-height:1.55;overflow-wrap:anywhere}
.cm-row-actions{display:flex;align-items:center;gap:2px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end}
.cm-row-actions>span{display:inline-flex;align-items:center;gap:2px;flex-wrap:nowrap}
.cm-badge{display:inline-flex;align-items:center;font-size:12px;font-weight:600;line-height:1;padding:5px 9px;border-radius:999px;border:1px solid var(--cm-hairline);color:var(--cm-graphite);white-space:nowrap}
.cm-badge--sage{border-color:transparent;background:light-dark(rgba(63,82,68,.14),rgba(124,146,130,.22));color:var(--cm-sage)}
.cm-badge--gold{border-color:transparent;background:light-dark(rgba(176,141,62,.18),rgba(201,168,90,.22));color:light-dark(#7a5f22,#d9bc7a)}
.cm-badge--danger{border-color:transparent;background:color-mix(in srgb,var(--color-danger) 12%,transparent);color:var(--cm-danger)}
.cm-badge--muted{background:transparent}
.cm-badge--neutral{background:var(--cm-linen)}
.cm-root button:not([data-manage-ds] *){margin-top:16px;padding:9px 18px;min-height:38px;border-radius:8px;border:1px solid transparent;cursor:pointer;font:inherit;font-size:14px;font-weight:600;background:var(--cm-sage);color:var(--cm-sage-ink)}
.cm-root button:not([data-manage-ds] *):hover:not(:disabled){filter:brightness(1.08)}
.cm-root button:not([data-manage-ds] *):disabled{opacity:.35;cursor:not-allowed}
.cm-root button:not([data-manage-ds] *):focus-visible,.cm-root input:not([data-manage-ds] *):focus-visible,.cm-root select:not([data-manage-ds] *):focus-visible,.cm-root textarea:focus-visible,.cm-root a:not([data-manage-ds] *):focus-visible{outline:2px solid var(--cm-sage);outline-offset:2px}
.cm-root button:not([data-manage-ds] *).cm-ghost{background:transparent;color:inherit;border-color:transparent;padding:7px 12px;min-height:34px;margin-top:0;font-weight:500}
.cm-root button:not([data-manage-ds] *).cm-ghost:hover:not(:disabled){background:var(--cm-linen);filter:none}
.cm-root button:not([data-manage-ds] *).cm-secondary{background:transparent;color:inherit;border-color:var(--cm-hairline);margin-top:0}
.cm-root button:not([data-manage-ds] *).cm-secondary:hover:not(:disabled){border-color:var(--cm-graphite);filter:none}
.cm-root button:not([data-manage-ds] *).cm-danger{background:transparent;color:var(--cm-danger);border:0;padding:6px 10px;margin-top:0;font-weight:500;text-align:left}
.cm-root button:not([data-manage-ds] *).cm-danger:hover:not(:disabled){background:color-mix(in srgb,var(--color-danger) 10%,transparent);filter:none}
.cm-root button:not([data-manage-ds] *).cm-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;min-height:30px;background:transparent;color:var(--cm-graphite);border:0;padding:0;margin-top:0;font-size:15px;line-height:1;border-radius:6px}
.cm-root button:not([data-manage-ds] *).cm-icon-btn:hover:not(:disabled){background:var(--cm-linen);color:inherit;filter:none}
.cm-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:16px}
.cm-actions button{margin-top:0}
.cm-menu-wrap{position:relative;display:inline-flex}
.cm-menu{position:absolute;right:0;top:calc(100% + 4px);z-index:20;min-width:190px;max-width:calc(100vw - 24px);max-height:calc(var(--vvh,100dvh) - 24px);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;padding:6px;border:1px solid var(--cm-hairline);border-radius:var(--cm-radius-input);background:var(--cm-paper);box-shadow:0 12px 32px rgba(0,0,0,.18);display:flex;flex-direction:column}
.cm-menu button{margin-top:0;width:100%;display:flex;align-items:center;gap:8px;text-align:left;padding:9px 12px;min-height:36px;border-radius:7px;font-size:14px}
.cm-root label:not([data-manage-ds] *){display:block;font-size:13px;font-weight:600;margin:20px 0 6px}
.cm-root h4{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--cm-graphite);margin:36px 0 12px;padding-top:24px;border-top:1px solid var(--cm-hairline)}
.cm-window-body .cm-card{border:0;background:transparent;padding:0;margin-top:0}
.cm-root h4:first-of-type{margin-top:24px;padding-top:0;border-top:0}
.cm-root input:not([data-manage-ds] *):not([type=checkbox]),.cm-root textarea,.cm-root select:not([data-manage-ds] *){width:100%;box-sizing:border-box;padding:10px 12px;min-height:40px;border-radius:8px;border:1px solid var(--cm-hairline);background:transparent;color:inherit;font:inherit;font-size:14px;line-height:1.45}
.cm-root input:not([data-manage-ds] *)[type=file]{padding:6px 0;border:0}
.cm-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 28px}
.cm-root--manage .cm-form-grid{max-width:880px}
.cm-form-grid .cm-field--wide{grid-column:1/-1}
.cm-check{display:flex;gap:10px;align-items:center;margin:14px 0 4px;font-size:14px;font-weight:500;cursor:pointer;width:fit-content}
.cm-error{color:var(--cm-danger);font-size:13px;margin:12px 0 0}
.cm-ok{color:var(--cm-sage);font-size:13px;margin:12px 0 0}
.cm-tier{padding:4px 0 8px;margin-top:8px}
.cm-tier h3{margin:0 0 4px;font-size:16px;font-weight:650;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cm-tier h3 .cm-muted{font-weight:400}
.cm-stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}
.cm-stats strong{font-size:26px;font-weight:650;display:block;line-height:1.15;color:var(--cm-ink)}
.cm-stats span{font-size:13px;color:var(--cm-graphite);display:block;margin-top:4px;white-space:normal;overflow:visible;overflow-wrap:anywhere}
.cm-root button:not([data-manage-ds] *).cm-stat,.cm-stats .cm-stat{display:block;width:100%;background:var(--cm-linen);border:1px solid var(--cm-hairline);border-radius:12px;padding:18px 20px;margin:0;min-height:0;text-align:left;cursor:pointer;color:var(--cm-ink);font:inherit}
.cm-root button:not([data-manage-ds] *).cm-stat:hover:not(:disabled){border-color:var(--cm-sage);filter:none}
.cm-root button:not([data-manage-ds] *).cm-stat:hover span{color:var(--cm-sage)}
/* Manage mode: workspace header + grouped sidebar (Stage A+B). */
.cm-manage-head{display:flex;flex-direction:column;gap:10px;margin-bottom:24px}
.cm-root a:not([data-manage-ds] *).cm-manage-back{display:inline-flex;align-items:center;min-height:44px;width:fit-content;font-size:14px;font-weight:600;color:var(--cm-graphite)}
.cm-root a:not([data-manage-ds] *).cm-manage-back:hover{color:inherit;text-decoration:none}
.cm-manage-title{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.cm-manage-title h1{margin:0}
.cm-manage-title h1 span{color:var(--cm-graphite);font-weight:500}
.cm-manage{display:grid;grid-template-columns:220px minmax(0,1fr);gap:36px;align-items:start}
.cm-manage-nav{position:sticky;top:18px;display:flex;flex-direction:column;gap:22px;max-height:calc(100dvh - 36px);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.cm-manage-group-label{margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--cm-graphite)}
.cm-manage-items{display:flex;flex-direction:column;gap:2px}
.cm-root button:not([data-manage-ds] *).cm-manage-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;margin:0;padding:9px 12px;min-height:44px;background:transparent;color:var(--cm-graphite);border:0;border-radius:9px;font-size:14.5px;font-weight:550;text-align:left}
.cm-root button:not([data-manage-ds] *).cm-manage-item:hover:not(:disabled){background:var(--cm-linen);color:inherit;filter:none}
.cm-root button:not([data-manage-ds] *).cm-manage-item--on{background:var(--cm-linen);color:var(--cm-ink);font-weight:700;box-shadow:inset 3px 0 0 var(--cm-sage)}
.cm-manage-badge{display:inline-grid;place-items:center;min-width:21px;height:21px;padding:0 6px;border-radius:999px;background:var(--cm-danger-solid);color:var(--cm-on-danger);font-size:11.5px;font-weight:750;flex:none}
.cm-manage-main{min-width:0}
@media(max-width:1024px){
.cm-manage{grid-template-columns:180px minmax(0,1fr);gap:24px}
.cm-stats{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
}
@media(max-width:640px){
.cm-manage{grid-template-columns:minmax(0,1fr);gap:18px}
.cm-manage-nav{position:static;flex-direction:row;gap:18px;max-height:none;overflow-y:visible;overflow-x:auto;flex-wrap:nowrap;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding-bottom:4px;mask-image:linear-gradient(to right,#000 calc(100% - 32px),transparent);-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 32px),transparent)}
.cm-manage-nav::-webkit-scrollbar{display:none}
.cm-manage-group{flex:none}
.cm-manage-items{flex-direction:row;gap:6px}
.cm-root button:not([data-manage-ds] *).cm-manage-item{width:auto;white-space:nowrap;border:1px solid var(--cm-hairline);border-radius:999px;padding:9px 14px}
.cm-root button:not([data-manage-ds] *).cm-manage-item--on{box-shadow:none;border-color:var(--cm-sage)}
}
.cm-quicklinks{display:flex;gap:16px;flex-wrap:wrap;margin:12px 0 0;font-size:13px}
.cm-quicklinks a{font-weight:600}
.cm-root table:not([data-manage-ds] *){width:100%;border-collapse:collapse;font-size:14px;margin-top:8px}
.cm-root th:not([data-manage-ds] *){text-align:left;font-size:12px;font-weight:600;color:var(--cm-graphite);padding:8px 12px 8px 0;border-bottom:1px solid var(--cm-hairline)}
.cm-root td:not([data-manage-ds] *){text-align:left;padding:14px 14px 14px 0;border-bottom:1px solid var(--cm-hairline);vertical-align:middle}
.cm-root tbody:not([data-manage-ds] *) tr:last-child td{border-bottom:0}
.cm-root td:not([data-manage-ds] *) select{width:auto;padding:5px 8px;font-size:13px}
.cm-table-wrap{overflow-x:auto;max-width:100%;box-sizing:border-box;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
.cm-table-wrap table{min-width:680px}
.cm-filters{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px;align-items:center}
.cm-filters input{flex:2;min-width:180px}
.cm-filters select{flex:1;min-width:120px;width:auto}
.cm-filters button{margin-top:0}
.cm-pager{display:flex;gap:12px;align-items:center;margin-top:20px;font-size:13px;color:var(--cm-graphite)}
.cm-plan-grid{display:grid;grid-template-columns:1fr 260px;gap:36px}
.cm-plan-preview{border:1px solid var(--cm-hairline);border-radius:12px;padding:20px;height:fit-content;background:var(--cm-linen)}
.cm-plan-preview strong{font-size:15px}
.cm-plan-price{font-size:20px;font-weight:650;margin:8px 0}
.cm-plan-preview ul{list-style:none;padding:0;margin:0;font-size:14px;display:grid;gap:6px}
.cm-benefit-row{display:flex;gap:6px;margin-bottom:8px;align-items:center}
.cm-benefit-row input{flex:1}
.cm-editor{border:1px solid var(--cm-hairline);border-radius:12px;margin:8px 0 4px;overflow:hidden}
.cm-toolbar{display:flex;flex-wrap:wrap;gap:2px;padding:6px;background:var(--cm-linen);border-bottom:1px solid var(--cm-hairline)}
.cm-root button:not([data-manage-ds] *).cm-tool{margin-top:0;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;min-height:34px;padding:0;flex-shrink:0;background:transparent;color:var(--cm-graphite);border:0;border-radius:7px;font-size:13px;font-weight:500}
.cm-root button:not([data-manage-ds] *).cm-tool:hover:not(:disabled){background:rgba(127,127,127,.14);filter:none}
.cm-root button:not([data-manage-ds] *).cm-tool--on{background:rgba(127,127,127,.25)}
.cm-editor .tiptap a.mention-chip{display:inline-flex;padding:1px 9px;border-radius:999px;border:1px solid var(--cm-hairline);background:rgba(127,127,127,.12);font-weight:600;text-decoration:none;color:inherit;white-space:nowrap}
.cm-editor .tiptap{padding:24px 28px;min-height:300px;outline:none;line-height:1.75;font-size:16.5px}
.cm-editor .tiptap p.is-editor-empty:first-child::before{content:attr(data-placeholder);opacity:.4;float:left;height:0;pointer-events:none}
.cm-editor .tiptap ul{list-style:disc;padding-left:1.4em}
.cm-editor .tiptap ol{list-style:decimal;padding-left:1.4em}
.cm-editor .tiptap blockquote{border-left:3px solid var(--cm-sage);margin-left:0;padding-left:1em;opacity:.85}
.cm-editor .tiptap img{max-width:100%;border-radius:8px}
.cm-editor .tiptap table{border-collapse:collapse;width:100%;margin:12px 0}
.cm-editor .tiptap th,.cm-editor .tiptap td{border:1px solid var(--cm-hairline);padding:6px 10px;text-align:left}
.cm-editor .tiptap ul[data-type=taskList]{list-style:none;padding-left:0}
.cm-editor .tiptap ul[data-type=taskList] li{display:flex;gap:8px;align-items:flex-start}
.cm-editor .tiptap pre{background:var(--cm-linen);padding:12px;border-radius:8px;overflow:auto}
.cm-editor .tiptap iframe{max-width:100%;aspect-ratio:16/9;width:100%;border:0;border-radius:8px}
@media (max-width:1024px){
.cm-plan-grid{grid-template-columns:1fr}
.cm-form-grid{grid-template-columns:1fr}
}
@media (max-width:640px){
.cm-root{padding:20px 12px 32px}
.cm-card{padding:16px}
.cm-tier{padding:16px}
.cm-editor .tiptap{padding:16px 14px;min-height:200px}
.cm-row{gap:8px}
}

.cm-row--clickable{cursor:pointer}
.cm-row--clickable:hover{background:var(--cm-linen)}
.cm-row--dragging{opacity:.45}
.cm-drag-handle{cursor:grab;opacity:.6;font-size:20px;padding:12px 10px;margin:-12px 0;min-width:44px;min-height:44px;display:inline-flex;align-items:center;justify-content:center;touch-action:none}
.cm-arrange-btn{min-width:44px;min-height:44px;font-size:18px}
.cm-quick-add{display:flex;gap:8px;margin:8px 0}.cm-quick-add input{flex:1;min-height:44px}
.cm-row[draggable=true]{cursor:grab}
.cm-row--drop{box-shadow:inset 0 2px 0 var(--color-brand)}
.cm-list-tools{display:flex;gap:10px;flex-wrap:wrap;margin:16px 0 8px;align-items:center}
.cm-list-tools input[type=search]{flex:2;min-width:160px}
.cm-list-tools select{flex:1;min-width:110px;width:auto}

.cm-inline-edit{display:inline-flex;gap:6px;align-items:center}
.cm-inline-edit input{width:auto}
.cm-bulkbar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:14px 0;padding:12px 16px;border-radius:10px;background:var(--cm-linen);font-size:13px}
.cm-bulkbar button{margin-top:0}
.cm-row-check{flex-shrink:0;width:16px;height:16px;margin:0 10px 0 0;accent-color:var(--cm-sage);cursor:pointer}
tr.cm-clickable{cursor:pointer}
tr.cm-clickable:hover td{background:var(--cm-linen)}
tr.cm-row--selected td{background:var(--cm-linen)}
/* D3: native <dialog> — ::backdrop replaces the backdrop div.
   Centering is the one global system (left/top 50% + translate,
   margin:0) in both hosts (.cm Manage and EmDash admin). Never
   margin:auto here: UA dialog inset right/bottom:0 + margin:auto
   splits the negative leftover of a 92dvh window and shifts it
   above the viewport on top of the translate (invite modal clip). */
.cm-root dialog.cm-window{padding:0;position:fixed;left:50%;top:50%;right:auto;bottom:auto;translate:-50% -50%;margin:0}
.cm-root dialog.cm-window::backdrop{background:var(--scrim, rgb(20 18 16 / 0.5))}
.cm-window{background:var(--cm-paper);color:var(--cm-ink);width:min(920px,calc(100vw - 40px));height:min(calc(var(--vvh,100dvh)*.92),960px);min-height:min(480px,calc(var(--vvh,100dvh)*.92));max-height:calc(var(--vvh,100dvh) - 40px);display:flex;flex-direction:column;border-radius:14px;border:1px solid var(--cm-hairline);box-shadow:0 24px 64px rgba(0,0,0,.28);box-sizing:border-box;overflow:hidden}
.cm-window--full{width:100%;height:var(--vvh,100dvh);max-height:none;border-radius:0}
.cm-root dialog.cm-window--full{left:0;top:auto;bottom:var(--kb-inset,0px);translate:none;width:100dvw;max-width:100dvw;height:var(--vvh,100dvh);max-height:var(--vvh,100dvh);margin:0;border-radius:0}
.cm-window-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 24px;border-bottom:1px solid var(--cm-hairline);flex-shrink:0}
.cm-window-title{margin:0;font-size:17px;letter-spacing:-.01em;font-weight:650;overflow-wrap:anywhere}
.cm-window-tools{display:flex;align-items:center;gap:6px;flex-shrink:0}
.cm-window-body{flex:1 1 auto;overflow-y:auto;overflow-x:hidden;padding:24px 28px 32px;min-height:0;min-width:0;overscroll-behavior:contain}
.cm-window-heading{display:flex;align-items:center;gap:12px;min-width:0}
.cm-window-back{flex-shrink:0;margin-left:-12px}
.cm-window-foot{display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:16px 24px;border-top:1px solid var(--cm-hairline);background:var(--cm-paper);flex-shrink:0}
.cm-window-foot button{margin-top:0}
.cm-window-foot .cm-foot-note{margin-right:auto;color:var(--cm-graphite);font-size:13px}
.cm-window-tabs{display:flex;gap:24px;border-bottom:1px solid var(--cm-hairline);margin:-8px 0 20px}
.cm-window-tabs button{margin:0 0 -1px;background:transparent;color:var(--cm-graphite);border:0;border-bottom:2px solid transparent;border-radius:0;padding:10px 2px;min-height:0;font-size:14px;font-weight:500}
.cm-window-tabs button:hover:not(:disabled){color:inherit;filter:none}
.cm-window-tabs button.cm-tab--on{color:inherit;font-weight:650;border-bottom-color:var(--cm-sage)}
.cm-lesson-screen{max-width:860px;margin:0 auto}
.cm-editor .tiptap{min-height:calc(var(--vvh,100dvh)*.46)}
.cm-row,.cm-root button:not([data-manage-ds] *){transition:background-color 150ms ease-out}
.cm-root ::selection{background:light-dark(rgba(63,82,68,.25),rgba(124,146,130,.35))}
@media (prefers-reduced-motion:reduce){.cm-row,.cm-root button:not([data-manage-ds] *){transition:none}}
@media (max-width:640px){.cm-window-body{padding:20px 16px 28px}.cm-window-head{padding:14px 16px;padding-top:max(14px,env(safe-area-inset-top))}.cm-window-foot{padding:14px 16px;padding-bottom:max(14px,env(safe-area-inset-bottom))}}
.cm-danger-zone{margin-top:36px;padding:20px;border-radius:12px;background:rgba(192,57,43,.05);border:1px solid rgba(192,57,43,.18)}
.cm-danger-zone h4{margin-top:0;padding-top:0;border-top:0;color:var(--cm-danger)}
.cm-field-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.cm-field-row select{width:auto;min-width:200px}

/* Stage 8 visual sweep */
.cm-root input:not([data-manage-ds] *)[type=checkbox],.cm-root input:not([data-manage-ds] *)[type=radio]{width:16px;height:16px;flex-shrink:0;accent-color:var(--cm-sage);cursor:pointer;margin:0}
.cm-check-inline{display:inline-flex;gap:10px;align-items:center;margin:0;cursor:pointer;font-size:13px;font-weight:500}
.cm-root input:not([data-manage-ds] *)::placeholder{color:var(--cm-graphite);opacity:.75}
.cm-root input:not([data-manage-ds] *)[type=search]{-webkit-appearance:none;appearance:none}
.cm-row--selected{background:var(--cm-linen)}
.cm-row .cm-row-title>span{display:inline-flex;align-items:center;min-width:0}
.cm-menu button.cm-ghost:hover:not(:disabled){background:var(--cm-linen)}
.cm-toolbar{flex-wrap:nowrap;overflow-x:auto;align-items:center;scrollbar-width:thin}
.cm-root button:not([data-manage-ds] *).cm-tool:hover:not(:disabled){color:var(--cm-ink)}
.cm-root button:not([data-manage-ds] *).cm-tool--on{color:var(--cm-ink);background:light-dark(rgba(63,82,68,.18),rgba(124,146,130,.3))}
.cm-root button:not([data-manage-ds] *).cm-tool--label{width:auto;padding:0 12px;gap:7px;font-size:13px;font-weight:600}
.cm-tool-sep{width:1px;height:20px;background:var(--cm-hairline);margin:0 5px;flex-shrink:0}
.cm-toolbar-spacer{flex:1;min-width:8px}
.cm-picklist{display:grid;gap:8px;margin-top:14px;max-height:calc(var(--vvh,100dvh)*.46);overflow-y:auto;padding-right:2px}
.cm-pickrow{display:flex;align-items:center;gap:12px;margin:0;padding:13px 16px;border:1px solid var(--cm-hairline);border-radius:10px;cursor:pointer;font-size:14px;font-weight:500;background:transparent}
.cm-pickrow:hover{border-color:var(--cm-graphite)}
.cm-pickrow--on{border-color:var(--cm-sage);background:light-dark(rgba(63,82,68,.08),rgba(124,146,130,.14))}
.cm-pickrow--off{opacity:.55;cursor:not-allowed}
.cm-pickrow-title{font-weight:600;overflow-wrap:anywhere}
.cm-pickrow .cm-muted{margin-left:auto;white-space:nowrap}
.cm-pickrow-sub{display:block;color:var(--cm-graphite);font-size:13px;font-weight:400;margin-top:3px;line-height:1.5}
.cm-dialog .cm-pickrow{margin-top:12px;align-items:flex-start}
.cm-dialog .cm-pickrow input{margin-top:3px}
.cm-dialog{width:min(460px,calc(100vw - 40px));max-height:calc(var(--vvh,100dvh) - 40px);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;background:var(--cm-paper);color:var(--cm-ink);border-radius:var(--cm-radius-card);border:1px solid var(--cm-hairline);box-shadow:0 24px 64px rgba(0,0,0,.28);padding:26px 28px}
.cm-root dialog.cm-dialog{position:fixed;left:50%;top:50%;right:auto;bottom:auto;translate:-50% -50%;margin:0}
.cm-root dialog.cm-dialog::backdrop{background:var(--scrim, rgb(20 18 16 / 0.5))}
.cm-dialog .cm-actions{position:sticky;bottom:0;background:var(--cm-paper);padding:12px 0}
.cm-dialog h3{margin:0 0 8px;font-size:17px;font-weight:650}
.cm-dialog p{margin:0;color:var(--cm-graphite);font-size:14px;line-height:1.6}
.cm-root button:not([data-manage-ds] *).cm-danger-solid{background:var(--cm-danger-solid);color:var(--cm-on-danger)}
.cm-root td:first-child,.cm-root th:first-child{padding-right:6px;width:34px}
@media (max-width:640px){
.cm-root{padding:16px 10px 28px}
.cm-card{padding:18px 16px;margin-top:18px}
.cm-filters input,.cm-filters select,.cm-list-tools input,.cm-list-tools select{flex:1 1 140px}
.cm-row{padding:14px 6px;margin:0 -6px}
.cm-row-meta{padding-left:26px}
.cm-stats{grid-template-columns:repeat(2,1fr)}
.cm-window-foot{flex-wrap:wrap}
.cm-pickrow{padding:12px}
.cm-pickrow .cm-muted{display:none}
}

/* Specificity fixes: .cm-root label/input rules must not flatten these */
.cm-root label:not([data-manage-ds] *).cm-check{display:flex;gap:10px;align-items:center}
.cm-root label:not([data-manage-ds] *).cm-check-inline{display:inline-flex;gap:10px;align-items:center}
.cm-root label:not([data-manage-ds] *).cm-pickrow{display:flex;gap:12px;align-items:center;margin:0}
.cm-root .cm-dialog label.cm-pickrow{align-items:flex-start}
.cm-root input:not([data-manage-ds] *).cm-row-check{margin:0 10px 0 0}
.cm-root .cm-bulkbar label{margin:0}
.cm-root .cm-dialog label.cm-pickrow{margin-top:12px}

.cm-row:has(.cm-row-check) .cm-row-meta{padding-left:26px}
.cm-list-tools button{margin-top:0}
.cm-list-tools input:not([type=search]){flex:2;min-width:160px}

@media (max-width:640px){
.cm-row{flex-wrap:wrap}
.cm-row-main{flex:1 1 100%}
.cm-row-actions{flex:1 1 100%;justify-content:flex-end;margin-top:6px}
.cm-row-title{overflow-wrap:normal}
.cm-bulkbar{gap:8px}
}
.cm-module{margin-top:18px}.cm-module-head{display:flex;align-items:center;gap:8px;padding:10px;background:var(--cm-linen);border-radius:10px}.cm-root .cm-module-toggle{background:transparent;flex:none;width:28px;height:28px;padding:0;background:transparent;color:var(--cm-graphite);font-size:13px}.cm-module-main{flex:1;min-width:0;display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:15px}.cm-module-count{color:var(--cm-graphite);font-size:13px;font-weight:400}.cm-nested{margin-left:36px}.cm-module-empty{margin:8px 0 4px 36px;color:var(--cm-graphite);font-size:13.5px}@media(max-width:640px){.cm-nested{margin-left:16px}.cm-module-empty{margin-left:16px}}
.cm-review{border:1px solid var(--cm-border);border-radius:12px;padding:16px;margin-top:12px}.cm-review-head{margin:0;font-size:14.5px}.cm-review-body{margin:8px 0;font-size:14px;line-height:1.55}.cm-review input{flex:1;min-width:200px}

/* Gate Stage 2: one-click gate control (segmented + stepper + inherit) */
.cm-gate{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:10px 0 14px}
.cm-module>.cm-gate{margin:8px 10px 4px}
.cm-nested>.cm-gate{margin:2px 10px 14px}
.cm-seg{display:inline-flex;border:1px solid var(--cm-hairline);border-radius:10px;overflow:hidden}
.cm-root .cm-seg button{margin:0;min-height:44px;padding:10px 16px;border:0;border-radius:0;background:transparent;color:var(--cm-graphite);font-size:13.5px;font-weight:600}
.cm-root .cm-seg button+button{border-left:1px solid var(--cm-hairline)}
.cm-root .cm-seg button:hover:not(:disabled){background:var(--cm-linen);filter:none}
.cm-root .cm-seg button.cm-seg--on{background:var(--cm-sage);color:var(--cm-sage-ink)}
.cm-stepper{display:inline-flex;align-items:center;gap:4px;font-size:13.5px;font-weight:600;white-space:nowrap}
.cm-root .cm-stepper button{margin:0;width:44px;height:44px;min-height:44px;padding:0;border:1px solid var(--cm-hairline);border-radius:10px;background:transparent;color:inherit;font-size:17px;line-height:1}
.cm-root .cm-stepper button:hover:not(:disabled){background:var(--cm-linen);filter:none}
.cm-stepper span{min-width:58px;text-align:center}
.cm-gate .cm-check-inline{min-height:44px}
.cm-gate-effective{font-size:13px;color:var(--cm-graphite);white-space:nowrap}
.cm-gate--inherited .cm-seg,.cm-gate--inherited .cm-stepper{opacity:.5}
/* Gate Stage 3: level-gate rows in Settings (stepper reused) */
.cm-level-gate{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:12px 0;border-bottom:1px solid var(--cm-hairline)}
.cm-level-gate:last-of-type{border-bottom:0}
.cm-level-gate__label{font-size:14.5px;font-weight:600}
@media(max-width:640px){
.cm-gate{gap:10px}
.cm-seg{display:flex;width:100%}
.cm-root .cm-seg button{flex:1;padding:10px 6px}
.cm-gate-effective{white-space:normal}
}

/* Mobile manage layer */
@media(max-width:640px){
.cm-root button:not([data-manage-ds] *){min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-ghost,.cm-root button:not([data-manage-ds] *).cm-danger{min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-icon-btn{width:44px;height:44px;min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-tool{width:44px;height:44px;min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-tool--label{width:auto}
.cm-root .cm-module-toggle{width:44px;height:44px}
.cm-menu button{min-height:44px}
.cm-root input:not([data-manage-ds] *):not([type=checkbox]):not([type=radio]),.cm-root select:not([data-manage-ds] *),.cm-root textarea{font-size:16px;min-height:44px}
.cm-root td select{font-size:16px;min-height:44px}
.cm-root dialog.cm-dialog{padding:22px 18px}
.cm-table-wrap{margin:0 -16px;padding:0 16px}
.cm-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
.cm-section-head{flex-wrap:wrap}
.cm-field-row select{min-width:0;flex:1}
.cm-review input{min-width:0}
.cm-filters input,.cm-filters select{flex:1 1 100%}
}
@media(max-width:640px){.cm-stats{grid-template-columns:1fr 1fr}.cm-root{padding:14px 8px 28px}}

/* Responsive contract: window tabs scroll, tables never bleed the
   page sideways, checkbox rows keep a real tap target. */
.cm-window-tabs{overflow-x:auto;flex-wrap:nowrap;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.cm-window-tabs::-webkit-scrollbar{display:none}
.cm-window-tabs button{flex:none;white-space:nowrap;scroll-snap-align:start}
.cm-window-tabs{scroll-snap-type:x proximity}
.cm-table-wrap{max-width:100%;overscroll-behavior-x:contain}
@media(max-width:640px){
.cm-window-tabs{gap:18px;margin-inline:-16px;padding-inline:16px}
.cm-window-tabs button{min-height:44px;padding:12px 2px}
.cm-root input:not([data-manage-ds] *)[type=checkbox],.cm-root input:not([data-manage-ds] *)[type=radio]{width:22px;height:22px}
.cm-check,.cm-check-inline,.cm-pickrow{min-height:44px}
.cm-root td:first-child,.cm-root th:first-child{min-width:44px}
.cm-root .cm-row-check{margin-right:6px}
}
/* Responsive contract: manage (box-sizing, no sideways bleed, 44px
   targets, grids/window collapse at 820, dialog sheet + landscape) */
.cm-root,.cm-root *,.cm-root *::before,.cm-root *::after{box-sizing:border-box}
.cm-root{width:100%;max-width:1120px}
.cm-root img,.cm-root video,.cm-root iframe,.cm-root pre{max-width:100%}
.cm-root pre{overflow-x:auto;-webkit-overflow-scrolling:touch}
.cm-card,.cm-section-head,.cm-row,.cm-bulkbar,.cm-filters,.cm-list-tools,.cm-pager,.cm-actions,.cm-gate,.cm-level-gate,.cm-field-row,.cm-benefit-row,.cm-inline-edit,.cm-quick-add,.cm-review{min-width:0;max-width:100%}
.cm-section-head>*{min-width:0}
.cm-quicklinks{gap:4px 16px}
.cm-quicklinks a{display:inline-flex;align-items:center;min-height:44px}
.cm-benefit-row input{flex:1;min-width:0}
.cm-benefit-row button{flex:none}
.cm-inline-edit{max-width:100%}
.cm-inline-edit input{flex:1 1 auto;min-width:0;max-width:100%}
.cm-field-row>*{min-width:0}
.cm-field-row select{flex:1 1 200px;min-width:0;max-width:100%}
.cm-field-row input,.cm-field-row textarea{flex:1 1 160px;min-width:0;max-width:100%}
.cm-filters input{min-width:min(180px,100%)}
.cm-filters select{min-width:min(120px,100%)}
.cm-list-tools input[type=search]{min-width:min(160px,100%)}
.cm-list-tools input:not([type=search]){min-width:min(160px,100%)}
.cm-list-tools select{min-width:min(110px,100%)}
.cm-quick-add input{flex:1;min-width:0}
.cm-review input{min-width:min(200px,100%)}
.cm-pickrow{min-width:0}
.cm-pickrow-title{min-width:0}
.cm-seg{max-width:100%}
.cm-menu{width:max-content;min-width:min(190px,calc(100vw - 24px));max-width:min(320px,calc(100vw - 24px));max-height:calc(var(--vvh,100dvh) - 24px);overflow-y:auto}
.cm-menu button{white-space:normal;overflow-wrap:anywhere}
.cm-table-wrap{width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
.cm-root td{overflow-wrap:anywhere}
.cm-root td select{max-width:100%}
.cm-editor{max-width:100%}
.cm-editor .tiptap{overflow-wrap:anywhere}
.cm-editor .tiptap table{display:block;width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
.cm-editor .tiptap th,.cm-editor .tiptap td{min-width:140px}
.cm-editor .tiptap pre{max-width:100%;overflow-x:auto}
@media(max-width:1024px){
.cm-plan-grid{grid-template-columns:minmax(0,1fr)}
.cm-form-grid{grid-template-columns:minmax(0,1fr)}
.cm-form-grid>*{min-width:0}
.cm-window-body{padding:20px 16px 28px}
.cm-window-head{padding:14px 16px;padding-top:max(14px,env(safe-area-inset-top))}
.cm-window-foot{padding:14px 16px;padding-bottom:max(14px,env(safe-area-inset-bottom));flex-wrap:wrap}
.cm-window-foot button{min-height:44px}
.cm-window-tabs{gap:18px;margin-inline:-16px;padding-inline:16px}
.cm-window-tabs button{min-height:44px;padding:12px 2px}
}
@media(max-width:640px){
.cm-section-head,.cm-actions,.cm-bulkbar,.cm-pager,.cm-row-actions,.cm-field-row,.cm-benefit-row,.cm-inline-edit,.cm-gate,.cm-level-gate,.cm-quick-add{flex-wrap:wrap}
.cm-actions button,.cm-bulkbar button,.cm-pager button,.cm-row-actions button,.cm-dialog .cm-actions button{min-height:44px}
.cm-pager a{display:inline-flex;align-items:center;min-height:44px}
.cm-row-actions{justify-content:flex-end}
.cm-check-inline{min-height:44px}
.cm-field-row select,.cm-field-row input,.cm-field-row textarea{flex:1 1 100%}
.cm-inline-edit{display:flex;width:100%}
.cm-benefit-row input{flex:1 1 160px}
.cm-quick-add input{flex:1 1 160px}
.cm-dialog .cm-actions{flex-wrap:wrap}
.cm-dialog .cm-actions button{flex:1 1 140px;min-height:48px}
.cm-root table{display:block;width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
.cm-root .cm-table-wrap table{display:table;width:100%;min-width:680px;overflow:visible}
.cm-table-wrap{margin:0;padding:0}
.cm-danger-zone{padding:16px}
}
@media(max-width:640px){
.cm-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.cm-root button:not([data-manage-ds] *).cm-stat,.cm-stats .cm-stat{padding:12px 10px;min-width:0}
.cm-stats strong{font-size:22px}
.cm-stats span{font-size:12px;white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
.cm-card{padding:16px 12px}
.cm-window-body{padding:16px 12px 24px}
.cm-window-head,.cm-window-foot{padding-inline:12px}
.cm-dialog{padding:20px 16px;padding-bottom:max(20px,env(safe-area-inset-bottom))}
}
@media(orientation:landscape) and (max-height:500px){
/* M-04: landscape phone keeps the sidebar, but the sticky community
   tab bar (44px + safe-top) covered its top; pin below it and let
   the nav scroll inside the visible height. */
.cm-manage-nav{top:calc(56px + env(safe-area-inset-top,0px));max-height:calc(var(--vvh,100dvh) - 72px - env(safe-area-inset-top,0px));overflow-y:auto;overscroll-behavior:contain}
}



/* Stage 7 tablet ceiling: Manage keeps desktop density above 1024;
   at/below it the phone 44px/16px contract applies (was <=640 only,
   so iPad-width Manage had 30-38px targets + iOS-zooming inputs). */
@media(max-width:1024px){
.cm-root button:not([data-manage-ds] *){min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-ghost,.cm-root button:not([data-manage-ds] *).cm-danger{min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-icon-btn{width:44px;height:44px;min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-tool{width:44px;height:44px;min-height:44px}
.cm-root button:not([data-manage-ds] *).cm-tool--label{width:auto}
.cm-root .cm-module-toggle{width:44px;height:44px}
.cm-menu button{min-height:44px}
.cm-window-tabs button{min-height:44px}
.cm-root input:not([data-manage-ds] *):not([type=checkbox]):not([type=radio]),.cm-root select:not([data-manage-ds] *),.cm-root textarea{font-size:16px;min-height:44px}
.cm-root td select{font-size:16px;min-height:44px}
.cm-root input:not([data-manage-ds] *)[type=checkbox],.cm-root input:not([data-manage-ds] *)[type=radio]{width:22px;height:22px}
.cm-check,.cm-check-inline,.cm-pickrow{min-height:44px}
}

/* M4 Manage mobile: secondary filters collapse behind a details
   summary (search stays visible); members table becomes cards
   <=1024 (M-05: tablet column is narrower than the 680px table, so
   Tier/Manage sat off-screen) — same card pattern, wider bound. */
.cm-filter-details{margin-top:12px}
.cm-filter-details>summary{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:8px 14px;border:1px solid var(--cm-hairline);border-radius:999px;font-size:13.5px;font-weight:650;cursor:pointer;list-style:none;width:fit-content}
.cm-filter-details>summary::-webkit-details-marker{display:none}
.cm-filter-details>summary::after{content:"▾";opacity:.6}
.cm-filter-details[open]>summary::after{content:"▴"}
.cm-filter-details .cm-filters{margin-top:12px}
.cm-members-search{margin-top:20px}
@media(max-width:1024px){
.cm-root .cm-table-wrap:has(.cm-members-table){overflow:visible}
.cm-root .cm-table-wrap table.cm-members-table{display:block;min-width:0;width:100%}
.cm-members-table thead{display:none}
.cm-members-table tbody{display:grid;gap:12px}
.cm-members-table tbody tr{display:block;border:1px solid var(--cm-hairline);border-radius:12px;padding:12px 14px;background:var(--cm-paper)}
.cm-members-table tbody tr.cm-row--selected{outline:2px solid var(--cm-sage);outline-offset:-2px}
.cm-members-table td{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid var(--cm-hairline);text-align:right;overflow-wrap:anywhere;min-width:0}
.cm-members-table td::before{content:attr(data-label);font-size:12px;font-weight:650;color:var(--cm-graphite);text-align:left;flex:none}
.cm-members-table td[data-label=""]::before{content:none}
.cm-members-table td:first-child{justify-content:flex-start;min-width:0;padding-top:0}
.cm-members-table td:nth-child(2){font-weight:650;font-size:15px}
.cm-members-table td:last-child{border-bottom:0;padding-bottom:0;justify-content:flex-end}
.cm-members-table td:last-child button{min-height:44px;padding:10px 18px}
.cm-members-table td select{min-width:140px;min-height:44px;font-size:16px}
.cm-root td:first-child.cm-members-check{min-width:44px}
}

/* Manage focused primitives (ui.tsx): Disclosure fold, SidePanel
   (head/body/foot reuse cm-window; desktop geometry lives in
   dialog.ts), StickySaveBar, compact empty, settings subtabs.
   One entrance motion: fade + small shift on --cm-anim. */
.cm-disclosure{border:1px solid var(--cm-hairline);border-radius:var(--cm-radius-card);margin-top:16px;max-width:100%;min-width:0}
.cm-root button:not([data-manage-ds] *).cm-disclosure-head{display:flex;align-items:center;gap:12px;width:100%;margin:0;padding:16px 20px;min-height:52px;background:transparent;color:inherit;border:0;border-radius:var(--cm-radius-card);text-align:left;font-size:15px;font-weight:650}
.cm-root button:not([data-manage-ds] *).cm-disclosure-head:hover:not(:disabled){background:var(--cm-linen);filter:none}
.cm-disclosure-title{min-width:0;overflow-wrap:anywhere}
.cm-disclosure-hint{color:var(--cm-graphite);font-size:13px;font-weight:400;min-width:0;overflow-wrap:anywhere}
.cm-disclosure-chevron{margin-left:auto;flex:none;color:var(--cm-graphite);font-size:13px;line-height:1;transition:transform var(--cm-anim)}
.cm-disclosure--open .cm-disclosure-chevron{transform:rotate(180deg)}
.cm-disclosure--open .cm-disclosure-head{border-radius:var(--cm-radius-card) var(--cm-radius-card) 0 0}
.cm-disclosure-body{padding:16px 20px 20px;border-top:1px solid var(--cm-hairline);min-width:0}
.cm-disclosure-body>.cm-card:first-child{margin-top:0}
.cm-side-panel-head{padding:16px 20px}
.cm-side-panel-body{padding:20px 24px 28px}
.cm-side-panel-foot{padding:14px 20px}
.cm-sticky-save{position:sticky;bottom:16px;z-index:30;display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:24px;padding:12px 16px;border:1px solid var(--cm-hairline);border-radius:12px;background:var(--cm-paper);box-shadow:0 12px 32px rgba(0,0,0,.18);animation:cm-sticky-save-in var(--cm-anim)}
.cm-sticky-save-text{margin-right:auto;font-size:13.5px;font-weight:600;color:var(--cm-graphite)}
.cm-sticky-save button{margin-top:0}
@keyframes cm-sticky-save-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.cm-empty--compact{padding:8px 0;font-size:13.5px}
.cm-window-tabs.cm-settings-subtabs,.cm-settings-subtabs .cm-window-tabs{margin:8px 0 20px}
@keyframes cm-window-in{from{opacity:0;transform:translateY(8px) scale(.995)}to{opacity:1;transform:none}}
@keyframes cm-side-panel-in{from{opacity:0;transform:translateX(32px)}to{opacity:1;transform:none}}
.cm-root dialog.cm-window[open]{animation:cm-window-in var(--cm-anim)}
.cm-root dialog.cm-window.cm-side-panel[open]{animation-name:cm-side-panel-in}
@media(max-width:1024px){
.cm-window-tabs.cm-settings-subtabs,.cm-settings-subtabs .cm-window-tabs{margin-inline:0;padding-inline:0}
.cm-side-panel-body{padding:16px 16px 24px}
.cm-side-panel-head,.cm-side-panel-foot{padding-inline:16px}
}
@media(max-width:640px){
.cm-root button:not([data-manage-ds] *).cm-disclosure-head{padding:14px 16px;min-height:52px}
.cm-disclosure-body{padding:14px 16px 18px}
.cm-sticky-save{bottom:max(12px,env(safe-area-inset-bottom))}
.cm-sticky-save-text{flex:1 1 100%}
}
@media (prefers-reduced-motion:reduce){
.cm-disclosure-chevron{transition:none}
.cm-sticky-save,.cm-root dialog.cm-window[open],.cm-root dialog.cm-window.cm-side-panel[open]{animation:none}
}
` + richBodyCss.replaceAll(".rich-body", ".cm-root .rich-body") + DIALOG_SHEET_CSS;

