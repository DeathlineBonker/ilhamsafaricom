// Shared dashboard styles (Admin Depth C).
export const css = `
.cm-root{max-width:880px;margin:0 auto;padding:24px}
.cm-root h1{font-size:22px;margin:0 0 4px}
.cm-muted{opacity:.65;font-size:13px}
.cm-card{border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:20px;margin-top:16px}
.cm-card>strong{font-size:16px}
.cm-root label{display:block;font-size:13px;font-weight:600;margin:14px 0 4px}
.cm-root input:not([type=checkbox]),.cm-root textarea,.cm-root select{width:100%;box-sizing:border-box;padding:9px 11px;border-radius:8px;border:1px solid rgba(127,127,127,.45);background:transparent;color:inherit;font:inherit}
.cm-root button{margin-top:14px;padding:8px 18px;border-radius:8px;border:0;cursor:pointer;font-weight:700;font:inherit;background:#1c1a18;color:#fbf9f5}
.cm-root button.cm-danger{background:transparent;color:#c0392b;border:1px solid rgba(192,57,43,.5);padding:5px 12px;margin-top:0}
.cm-root table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
.cm-root th,.cm-root td{text-align:left;padding:7px 8px;border-bottom:1px solid rgba(127,127,127,.2);vertical-align:middle}
.cm-error{color:#c0392b;font-size:13px;margin-top:10px}
.cm-ok{color:#1e8449;font-size:13px;margin-top:10px}
.cm-tier{border:1px solid rgba(127,127,127,.25);border-radius:10px;padding:16px;margin-top:14px}
.cm-tier h3{margin:0;font-size:15px}
.cm-check{display:flex;gap:8px;align-items:center;margin-top:14px;font-size:13px;font-weight:600}
.cm-stats{display:flex;gap:28px;margin-top:14px;flex-wrap:wrap}
.cm-stats strong{font-size:20px;display:block}
.cm-stats span{font-size:12px;opacity:.65}
.cm-root button:disabled{opacity:.35;cursor:not-allowed}
.cm-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-top:18px;border-bottom:1px solid rgba(127,127,127,.3);padding-bottom:10px}
.cm-tabs button{margin-top:0;background:transparent;color:inherit;border:1px solid rgba(127,127,127,.35)}
.cm-tabs button.cm-tab--on{background:#1c1a18;color:#fbf9f5}
.cm-toast{position:sticky;top:12px;background:#1c1a18;color:#fbf9f5;padding:10px 16px;border-radius:10px;font-size:13.5px;z-index:5}
.cm-editor{border:1px solid rgba(127,127,127,.3);border-radius:12px;margin:6px 0 12px;overflow:hidden}
.cm-toolbar{display:flex;flex-wrap:wrap;gap:2px;padding:6px;background:rgba(127,127,127,.08);border-bottom:1px solid rgba(127,127,127,.2)}
.cm-root button.cm-tool{margin-top:0;padding:5px 11px;background:transparent;color:inherit;border:0;border-radius:7px;font-size:13px}
.cm-root button.cm-tool--on{background:rgba(127,127,127,.25)}
.cm-editor .tiptap{padding:20px 22px;min-height:260px;outline:none;line-height:1.75;font-size:16.5px}
.cm-editor .tiptap p.is-editor-empty:first-child::before{content:attr(data-placeholder);opacity:.4;float:left;height:0;pointer-events:none}
.cm-editor .tiptap ul{list-style:disc;padding-left:1.4em}
.cm-editor .tiptap ol{list-style:decimal;padding-left:1.4em}
.cm-editor .tiptap blockquote{border-left:3px solid rgba(127,127,127,.4);margin-left:0;padding-left:1em;opacity:.85}
.cm-editor .tiptap img{max-width:100%;border-radius:8px}
.cm-editor .tiptap table{border-collapse:collapse;width:100%;margin:12px 0}
.cm-editor .tiptap th,.cm-editor .tiptap td{border:1px solid rgba(127,127,127,.4);padding:6px 10px;text-align:left}
.cm-editor .tiptap ul[data-type=taskList]{list-style:none;padding-left:0}
.cm-editor .tiptap ul[data-type=taskList] li{display:flex;gap:8px;align-items:flex-start}
.cm-editor .tiptap pre{background:rgba(127,127,127,.12);padding:12px;border-radius:8px;overflow:auto}
.cm-editor .tiptap iframe{max-width:100%;aspect-ratio:16/9;width:100%;border:0;border-radius:8px}
.cm-filters{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
.cm-filters input{flex:2;min-width:180px}
.cm-filters select{flex:1;min-width:120px;width:auto}
.cm-filters button{margin-top:0}
.cm-root button.cm-ghost{background:transparent;color:inherit;border:1px solid rgba(127,127,127,.4);padding:5px 12px;margin-top:0}
.cm-pager{display:flex;gap:10px;align-items:center;margin-top:12px;font-size:13px}
.cm-plan-grid{display:grid;grid-template-columns:1fr 240px;gap:20px}
@media (max-width:720px){.cm-plan-grid{grid-template-columns:1fr}}
.cm-plan-preview{border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:16px;height:fit-content}
.cm-plan-price{font-size:20px;font-weight:700;margin:6px 0}
.cm-plan-preview ul{list-style:none;padding:0;margin:0}
.cm-benefit-row{display:flex;gap:6px;margin-bottom:6px}
.cm-benefit-row input{flex:1}
.cm-quicklinks{display:flex;gap:16px;flex-wrap:wrap;margin:10px 0 0;font-size:13.5px}
.cm-quicklinks a{color:inherit;font-weight:600}
.cm-table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
.cm-table-wrap table{min-width:640px}
@media (max-width:640px){
.cm-root{padding:16px 12px}
.cm-card{padding:16px 14px}
.cm-editor .tiptap{padding:16px 14px;min-height:200px}
.cm-stats{gap:18px}
.cm-tabs button{padding:8px 12px}
}
`;
