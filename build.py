#!/usr/bin/env python3
"""Builds whole-site.html from shell.js plus the games single-file project."""
import json
import re
import urllib.request
from pathlib import Path

here = Path(__file__).resolve().parent
src = here.parent / "stupid-singlefile/post-wisp/singlefile"
js = (src / "single.js").read_text()
page = (src / "single.html").read_text()

# single.js = libcurl client, then transport setup, then the games app
client, rest = js.split("// const { default: LibcurlClient }")
games_app = "window.fetch = async function" + rest.split("window.fetch = async function", 1)[1]
games_app = "const transport = window.parent.bsTransport;\n" + games_app
# from file:// the bootstrap URL is unreachable, leaving contentDocument null
boot = 'frame.src = location.origin + "/__frame_bootstrap__?" + Date.now();'
assert boot in games_app
games_app = games_app.replace(boot, 'if (location.protocol === "file:") frame.srcdoc = " "; else ' + boot)
# openGame() writes right after src=about:blank, and the late navigation can wipe it
blank = 'frame.src = "about:blank";\n    frame.contentDocument.open();'
assert blank in games_app
games_app = games_app.replace(blank, 'await new Promise((r) => { frame.addEventListener("load", () => setTimeout(r), { once: true }); frame.srcdoc = " "; });\n    frame.contentDocument.open();')
# the request shim has to run before the game's own head scripts
shim = "doc.head.appendChild(script);"
assert games_app.count(shim) == 1
games_app = games_app.replace(shim, "doc.head.prepend(script);")
# it also called each handler by hand (with no event) and then again through
# dispatchEvent, which already runs on* handlers. Phaser reads event.target and died.
games_app, n = re.subn(
    r'typeof (\w+)\.on(\w+)=="function"&&\1\.on\2\([^;,]*?\),(?=\1\.dispatchEvent\(new Event\("\2"\)\))', "", games_app)
assert n >= 8, n
xhr = 'e.responseType==="json"?JSON.parse(r):r'
assert games_app.count(xhr) == 1
games_app = games_app.replace(
    xhr, 'e.responseType==="json"?JSON.parse(r):e.responseType==="blob"?new Blob([t.body],{type:n.get("content-type")||""}):r')
# fetch(new URL(...)) has no .url, which broke every Ruffle (Flash) game
url_arg = 'typeof e!="string"&&(e=e.url)'
assert games_app.count(url_arg) == 1
games_app = games_app.replace(url_arg, 'typeof e!="string"&&(e=e.url??String(e))')
# inlined scripts still report their original src, which Ruffle and webpack
# bundles use to find the rest of their files
for old, new in [
    ('get(){return p.get.call(this)}', 'get(){return p.get.call(this)||this.dataset.bsSrc||""}'),
    ('e.removeAttribute("src");\n                console.log(', 'e.removeAttribute("src");\n                e.dataset.bsSrc = url2.href;\n                console.log('),
]:
    assert games_app.count(old) == 1, old
    games_app = games_app.replace(old, new)
# games the site sends isolation headers for are served by sw.js, not written into the frame
direct = 'let res = await fetch("https://bestspark.org" + url);\n'
assert games_app.count(direct) == 1
games_app = games_app.replace(direct, direct + '    if (await window.parent.bsIsolated(url, res.headers, frame)) return frame;\n')
# writing the game from inside the frame's load event means its own onload never fires
settle = 'frame.addEventListener("load", resolve, { once: true });'
assert games_app.count(settle) == 1
games_app = games_app.replace(settle, 'frame.addEventListener("load", () => setTimeout(resolve), { once: true });')
# the live games page moved these; single.js is behind (see games/index.js)
assert '"/games/brgstatic/"' in games_app
games_app = games_app.replace('"/games/brgstatic/"', '"/games/ports/brgstatic/"')
# keep "</script" from ending the tag early
games_app = games_app.replace("</script", "<\\/script")

page, n = re.subn(r'<script defer src="single\.js" type="module"></script>', "", page)
assert n == 1
base = '<base href="https://bestspark.org/games/" target="_blank" />'
page, n = re.subn(r'<base target="_blank" />', lambda m: base, page)
assert n == 1
page, n = re.subn("</body>", lambda m: f'<script type="module">{games_app}</script></body>', page)
assert n == 1

shell = (here / "shell.js").read_text()
games_const = "const GAMES_HTML = " + json.dumps(page).replace("</", "<\\/") + ";\n"
assert "</script" not in client + shell
out = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>BestSpark's Site</title>
<style>html,body,iframe{{margin:0;width:100%;height:100%;border:0;background:#000;color:#fff;overflow:hidden}}
#status{{position:fixed;left:8px;bottom:8px;font:14px sans-serif;background:#222;padding:4px 8px}}</style>
</head>
<body>
<iframe id="view"></iframe>
<div id="status">Loading...</div>
<script type="module">
{client}
{games_const}
{shell}
</script>
</body>
</html>
"""
(here / "whole-site.html").write_text(out)
print("wrote", len(out), "chars")

# SVG documents can't run module scripts, but an HTML iframe inside one can,
# so the wrapper just writes the whole page into a frame.
payload = json.dumps(out).replace("]]>", "]]\\u003e")
svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
<title>BestSpark's Site</title>
<foreignObject width="100%" height="100%">
<iframe xmlns="http://www.w3.org/1999/xhtml" id="site" allowfullscreen="allowfullscreen" style="display:block;width:100vw;height:100vh;border:0;background:#000"></iframe>
</foreignObject>
<script><![CDATA[
// gn-math games add their ad script to the top document and quit if it doesn't run;
// plain createElement in an SVG document makes inert elements
document.createElement = (name) => document.createElementNS("http://www.w3.org/1999/xhtml", name);
const d = document.getElementById("site").contentDocument;
d.open();
d.write({payload});
d.close();
]]></script>
</svg>
"""
(here / "whole-site.svg").write_text(svg)
print("wrote", len(svg), "chars")


# sw.js sits next to the page and makes /sjp/ work there. It is the site's own worker
# (blocklist included) with its imports inlined, and it also serves the runtime files.
def site(path):
    req = urllib.request.Request("https://bestspark.org" + path, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as res:
        return res.read().decode()

worker, n = re.subn(r'importScripts\("([^"]+)"\);', lambda m: site(m[1]), site("/sjp/sw.js"))
assert n == 2 and "importScripts(" not in worker
files = {path: site(path) for path in ("/sjp/sj/sj.js", "/sjp/dark-inject.js")}
files["/sync-xhr-worker.js"] = (here / "sync-xhr-worker.js").read_text()
isolated = json.dumps((here / "isolated.js").read_text())
sw = f"""const FILES = {json.dumps(files)};
self.addEventListener("fetch", (event) => {{
    const base = new URL(self.registration.scope);
    const url = new URL(event.request.url);
    const file = url.origin === base.origin && FILES["/" + url.pathname.slice(base.pathname.length)];
    if (!file) return;
    event.stopImmediatePropagation();
    event.respondWith(new Response(file, {{ headers: {{ "content-type": "text/javascript", "cross-origin-embedder-policy": "require-corp" }} }}));
}});
async function isolatedFile(request, path) {{
    const scope = new URL(self.registration.scope).pathname;
    const pages = (await clients.matchAll({{ type: "window", includeUncontrolled: true }}))
        .filter((c) => c.url.startsWith("http") && new URL(".", c.url).pathname === scope)
        .sort((a, b) => b.focused - a.focused);
    if (!pages.length) return new Response("Keep the BestSpark tab open: it loads this game's files.", {{ status: 503 }});
    const {{ port1, port2 }} = new MessageChannel();
    const reply = new Promise((resolve) => (port1.onmessage = (e) => resolve(e.data)));
    pages[0].postMessage({{ bsFile: {{ path, method: request.method, range: request.headers.get("range") }} }}, [port2]);
    const res = await reply;
    if (res.error) return new Response(res.error, {{ status: 502 }});
    const headers = new Headers(res.headers);
    // libcurl already decoded the body
    if (headers.has("content-encoding")) ["content-encoding", "content-length"].forEach((h) => headers.delete(h));
    let body = res.body;
    if (/text\\/html/.test(headers.get("content-type"))) {{
        body = (await new Response(body).text()).replaceAll("=/games/", "=" + scope + "games/")
            .replace(/^\\s*<!doctype[^>]*>/i, (tag) => tag + "<script>" + {isolated}.replaceAll("SCOPE\\"", scope + "\\"") + "</script>");
        headers.delete("content-length");
    }}
    return new Response(body, {{ status: res.status, headers }});
}}
self.addEventListener("fetch", (event) => {{
    const base = new URL(self.registration.scope);
    const url = new URL(event.request.url);
    const path = "/" + url.pathname.slice(base.pathname.length) + url.search;
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || !path.startsWith("/games/ports/")) return;
    event.stopImmediatePropagation();
    event.respondWith(isolatedFile(event.request, path));
}});
{worker}
"""
(here / "sw.js").write_text(sw)
print("wrote", len(sw), "chars")
