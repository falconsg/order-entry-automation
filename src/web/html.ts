/** The page frame and its style. Everything dynamic is escaped, and no page runs scripts. */

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const STYLE = `
  :root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--ink:#17212b;--soft:#5a6672;--line:#d9dee4;--go:#1b5e8c;--go-ink:#fff;
    --warn-bg:#fff6dd;--warn-line:#e0b64a;--bad:#a32920;--bad-bg:#fbe6e3;--bad-line:#e3aaa4;--good:#1d6b3f;--good-bg:#e0f2e7;--tag:#e9ecf0}
  @media (prefers-color-scheme:dark){:root{--bg:#11171d;--card:#1a222a;--ink:#e7ecf1;--soft:#9ba8b4;--line:#313c47;--go:#5aa5d6;--go-ink:#0c1a24;
    --warn-bg:#332a12;--warn-line:#8f7326;--bad:#f5a59d;--bad-bg:#43201d;--bad-line:#84443d;--good:#8fd3ac;--good-bg:#1b3d2a;--tag:#2a343e}}
  *{box-sizing:border-box}
  body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);margin:0}
  main{max-width:860px;margin:0 auto;padding:32px 20px 64px} main.wide{max-width:1360px} main.narrow{max-width:500px;padding-top:12vh}
  h1{font-size:1.5rem;line-height:1.25;margin:0;overflow-wrap:anywhere} h2{font-size:1.05rem;margin:32px 0 10px} h3{font-size:1rem;margin:0}
  p{margin:8px 0} a{color:var(--go)} .soft{color:var(--soft)} .small{font-size:.875rem} .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin:0 0 16px} .card>:first-child{margin-top:0} .card>:last-child{margin-bottom:0}
  .top{display:flex;justify-content:space-between;gap:4px 16px;align-items:center} .top p{margin:4px 0 0;overflow-wrap:anywhere} .top button{white-space:nowrap}
  .row{display:flex;gap:4px 10px;align-items:center;flex-wrap:wrap}
  .note,.stop{border-radius:8px;padding:8px 14px;margin:12px 0;border:1px solid var(--warn-line);background:var(--warn-bg)} .stop{border-color:var(--bad-line);background:var(--bad-bg)}
  .note p,.stop p{margin:4px 0} .note ul,.stop ul{margin:4px 0;padding-left:20px}
  .done{border:1px solid var(--line);border-left:4px solid var(--go);background:var(--card);border-radius:8px;padding:6px 14px;margin:16px 0}
  .tag{font-size:.8125rem;font-weight:600;border-radius:99px;padding:2px 10px;background:var(--tag);white-space:nowrap}
  .tag.bad{background:var(--bad-bg);color:var(--bad)} .tag.good{background:var(--good-bg);color:var(--good)} .tag.warn{background:var(--warn-bg)}
  .rows{padding:0;overflow:hidden} .rows a{display:grid;grid-template-columns:1fr auto;gap:2px 16px;padding:14px 20px;color:inherit;text-decoration:none;border-top:1px solid var(--line)}
  .rows a:first-child{border-top:0} .rows a:hover{background:var(--bg)} .rows p{margin:0;overflow-wrap:anywhere} .who{font-weight:600} .rows .soft{font-size:.9375rem}
  dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0} dt{color:var(--soft)} dd{margin:0;overflow-wrap:anywhere}
  .sides section>.note:first-of-type,.sides section>form>.note:first-of-type,.sides section>form>.stop:first-of-type{margin-top:0}
  .sides{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:start;margin-top:20px}
.original .card{margin:0}
  .mail{white-space:pre-wrap;overflow-wrap:anywhere;border-top:1px solid var(--line);margin-top:14px;padding-top:14px} pre.mail{font:.8125rem/1.6 ui-monospace,Menlo,Consolas,monospace;white-space:pre;overflow-x:auto;margin-bottom:0}
  iframe{display:none;width:100%;height:70vh;min-height:460px;border:1px solid var(--line);border-radius:8px;background:#fff;margin-top:10px}
  label{font-weight:600;font-size:.875rem;display:block} label span{display:block;margin-bottom:4px}
  input,select,textarea{font:inherit;color:inherit;background:var(--bg);width:100%;min-height:42px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;display:block}
  textarea{min-height:72px;resize:vertical} input[type=checkbox]{width:20px;height:20px;min-height:0;margin:0;flex:none;accent-color:var(--go)}
  label.tick{display:flex;gap:10px;align-items:center;font-weight:400;font-size:1rem} label.tick.small{font-size:.875rem}
  .fields{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin:12px 0} .fields>*{grid-column:span 6} .fields>.half{grid-column:span 3} .fields>.third{grid-column:span 2}
  .line{border-top:1px solid var(--line);padding:16px 0;margin:0} .line:first-of-type{border-top:0;padding-top:12px} .line.out{opacity:.65}
  .line .fields{margin:10px 0 8px} .line .row{justify-content:space-between}
  .sum{display:flex;justify-content:space-between;border-top:1px solid var(--line);padding-top:14px;margin:0 0 8px;font-size:1.125rem;font-weight:600}
  .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px} form{margin:0}
  button{font:inherit;min-height:44px;padding:8px 18px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}
  button.primary{background:var(--go);border-color:var(--go);color:var(--go-ink);font-weight:600} button.default{position:absolute;left:-9999px}
  :focus-visible{outline:3px solid var(--go);outline-offset:2px} .rows a:focus-visible{outline-offset:-3px}
  table{width:100%;border-collapse:collapse} th{text-align:left;font-size:.875rem;color:var(--soft);font-weight:600} th,td{padding:8px 12px 8px 0;border-top:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere} tr:first-child th{border-top:0} th:last-child,td:last-child{padding-right:0} th.num{text-align:right}
  details{margin-top:32px} summary{cursor:pointer} details .card{margin-top:12px}
  @media (min-width:1000px){.sides{grid-template-columns:minmax(0,1fr) minmax(0,1fr)} .original{position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto} iframe{display:block}}
  @media (max-width:600px){main{padding:20px 14px 48px} .card{padding:16px} .rows{padding:0} .rows a{padding:13px 16px} .actions button{flex:1 1 auto} .fields>.third{grid-column:span 3}}`;

export function page(title: string, body: string, options: { width?: 'narrow' | 'wide'; refresh?: string } = {}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">${options.refresh ? `<meta http-equiv="refresh" content="60;url=${options.refresh}">` : ''}
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main${options.width ? ` class="${options.width}"` : ''}>${body}</main></body></html>`;
}

/** Send a page that can't be framed, cached, or run scripts. Only this site's own PDFs may appear inside it. */
export function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  });
}

export function messagePage(title: string, message: string, status: number, link?: { href: string; label: string }): Response {
  const more = link ? `<p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>` : '';
  return htmlResponse(page(title, `<div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${more}</div>`, { width: 'narrow' }), status);
}
