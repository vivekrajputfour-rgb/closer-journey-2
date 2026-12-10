#!/usr/bin/env python3
"""Turns SETUP-GUIDE.md into one self-contained, interactive HTML page: tick-boxes that remember progress,
copy buttons on every code block, a progress bar and a contents list. Usage: python3 scripts/guide_to_html.py [out.html]"""
import re, sys, html
from pathlib import Path
import markdown

root = Path(__file__).resolve().parent.parent
src = (root / "SETUP-GUIDE.md").read_text()
out = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "SETUP-GUIDE.html"

# task list items -> real checkboxes
n = 0
def box(m):
    global n; n += 1
    return f'- <label class="step"><input type="checkbox" data-i="{n}"><span>'
lines = []
for ln in src.splitlines():
    m = re.match(r"^- \[ \] (.*)$", ln)
    lines.append(f'- <label class="step"><input type="checkbox" data-i="{(n := n + 1)}"><span>{m.group(1)}</span></label>' if m else ln)
body = markdown.markdown("\n".join(lines), extensions=["fenced_code", "tables", "toc", "md_in_html"], extension_configs={"toc": {"toc_depth": "2"}})
# inline markdown inside <span> is not parsed by python-markdown, so parse it separately
def inline(m):
    t = markdown.markdown(m.group(2)); t = re.sub(r"^<p>|</p>$", "", t.strip())
    return m.group(1) + t + "</span></label>"
body = re.sub(r'(<label class="step"><input type="checkbox" data-i="\d+"><span>)(.*?)</span></label>', inline, body, flags=re.S)
parts = [(re.sub(r"<.*?>", "", t), i) for i, t in re.findall(r'<h2 id="([^"]+)">(.*?)</h2>', body)]
toc = "".join(f'<a href="#{i}">{html.escape(t)}</a>' for t, i in [(t, i) for i, t in re.findall(r'<h2 id="([^"]+)">(.*?)</h2>', body)] for t, i in [(re.sub(r"<.*?>", "", t), i)])
page = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Closer Journey setup guide</title><style>
:root{{--bg:#f7f7f5;--card:#fff;--ink:#1a1a1a;--mute:#666;--line:#e3e3df;--blue:#257de0;--soft:#e6f0fc;--good:#0a8a1f}}
@media(prefers-color-scheme:dark){{:root{{--bg:#161616;--card:#1f1f1f;--ink:#ececec;--mute:#a0a0a0;--line:#333;--blue:#5aa2ef;--soft:#16293f;--good:#53c556}}}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}}
.wrap{{max-width:1040px;margin:0 auto;display:grid;grid-template-columns:230px 1fr;gap:32px;padding:24px 20px 80px}}
nav{{position:sticky;top:16px;align-self:start;font-size:14px;display:flex;flex-direction:column;gap:2px}}nav a{{color:var(--mute);text-decoration:none;padding:6px 10px;border-radius:8px}}nav a:hover{{background:var(--soft);color:var(--blue)}}
.bar{{height:8px;background:var(--line);border-radius:4px;overflow:hidden;margin:6px 0 4px}}.bar i{{display:block;height:100%;background:var(--good);width:0;transition:width .3s}}
main{{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:12px 32px 40px;min-width:0}}
h1{{font-size:28px;margin:22px 0 8px}}h2{{font-size:22px;margin:44px 0 10px;padding-top:18px;border-top:1px solid var(--line)}}h3{{font-size:17px;margin:26px 0 6px}}
ul{{padding-left:0;list-style:none}}li{{margin:8px 0}}ul ul{{padding-left:22px}}
label.step{{display:flex;gap:12px;align-items:flex-start;padding:10px 12px;border:1px solid var(--line);border-radius:10px;cursor:pointer}}label.step:hover{{background:var(--soft)}}
label.step input{{margin-top:6px;width:18px;height:18px;flex:none;accent-color:var(--good)}}label.step:has(input:checked){{opacity:.55;border-style:dashed}}label.step:has(input:checked) span{{text-decoration:line-through}}
pre{{position:relative;background:#101418;color:#e8eaed;border-radius:10px;padding:14px 16px;overflow:auto;font-size:13px;line-height:1.5}}code{{font:13px ui-monospace,Menlo,Consolas,monospace}}p code,li code,td code{{background:var(--soft);padding:1px 6px;border-radius:5px}}
.copy{{position:absolute;top:8px;right:8px;background:#2a323b;color:#fff;border:0;border-radius:6px;padding:3px 9px;font-size:12px;cursor:pointer}}
table{{border-collapse:collapse;width:100%;font-size:14px;margin:12px 0;display:block;overflow-x:auto}}th,td{{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}}th{{background:var(--soft)}}
blockquote{{margin:14px 0;padding:10px 16px;border-left:4px solid var(--blue);background:var(--soft);border-radius:0 10px 10px 0}}blockquote p{{margin:4px 0}}
button.reset{{margin-top:10px;font-size:12px;background:none;border:1px solid var(--line);color:var(--mute);border-radius:8px;padding:4px 10px;cursor:pointer}}
@media(max-width:820px){{.wrap{{grid-template-columns:1fr}}nav{{position:static;flex-direction:row;flex-wrap:wrap}}main{{padding:8px 16px 30px}}}}
</style></head><body><div class="wrap"><nav><b>Progress</b><div class="bar"><i id="bar"></i></div><span id="cnt" style="font-size:12px;color:var(--mute)"></span>{toc}<button class="reset" onclick="if(confirm('Clear all ticks?')){{localStorage.removeItem('cj-guide');location.reload()}}">Clear ticks</button></nav><main>{body}</main></div>
<script>
let saved={{}};try{{saved=JSON.parse(localStorage.getItem('cj-guide')||'{{}}')}}catch(e){{}}
const boxes=[...document.querySelectorAll('input[data-i]')];
function paint(){{const d=boxes.filter(b=>b.checked).length;document.getElementById('bar').style.width=(d/boxes.length*100)+'%';document.getElementById('cnt').textContent=d+' of '+boxes.length+' steps done'}}
boxes.forEach(b=>{{b.checked=!!saved[b.dataset.i];b.addEventListener('change',()=>{{saved[b.dataset.i]=b.checked;try{{localStorage.setItem('cj-guide',JSON.stringify(saved))}}catch(e){{}}paint()}})}});paint();
document.querySelectorAll('pre').forEach(p=>{{const b=document.createElement('button');b.className='copy';b.textContent='Copy';b.onclick=()=>{{const t=p.innerText.replace(/\\nCopy$/,'');(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(()=>{{b.textContent='Copied'}},()=>{{const r=document.createRange();r.selectNodeContents(p.querySelector('code')||p);const s=getSelection();s.removeAllRanges();s.addRange(r);b.textContent='Press Ctrl+C'}});setTimeout(()=>b.textContent='Copy',1800)}};p.appendChild(b)}});
</script></body></html>"""
out.write_text(page)
print("wrote", out, "checkboxes:", n)
