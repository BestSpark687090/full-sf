// Tiny browser for bestspark.org: every page and asset comes over wisp/libcurl.
// build.py appends this after the libcurl client, and defines GAMES_HTML.
const SITE = "https://bestspark.org";
const server = localStorage.getItem("wispServer") || "wss://bestspark.org/wisp/";
const transport = new LibcurlClient({ wisp: server });
const ready = transport.init();
const nativeFetch = window.fetch.bind(window);
// the page the browser really loaded: the SVG wrapper if there is one, else this one
const outer = frameElement ? parent : window;
const app = outer.location.href.split("#")[0];
const dir = new URL(".", app).pathname;
// the proxy needs a service worker, so an http(s) host with sw.js next to this file
const canProxy = location.protocol.startsWith("http") && outer.navigator.serviceWorker
    ? nativeFetch(app.replace(/[^/]*$/, "sw.js"), { method: "HEAD" }).then((r) => r.ok, () => false)
    : Promise.resolve(false);
// server apps that can't be inlined
const EXTERNAL = /^\/(pxy|sparky|wisp)(\/|$)/;
const isExternal = async (path) => EXTERNAL.test(path) || (/^\/sjp(\/|$)/.test(path) && !(await canProxy));
const history_ = [];

// libcurl keeps no cookie jar here, and the chat login needs one
// memory only: on a CDN every other page shares our origin and could read storage
const jar = {};
const cookieHeader = () => Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ");
function saveCookies(pairs) {
    for (const [key, value] of pairs) {
        if (key.toLowerCase() !== "set-cookie") continue;
        const [, name, v] = value.match(/^\s*([^=;]+)=([^;]*)/) || [];
        if (!name) continue;
        if (v && !/max-age=0|expires=thu, 01.jan.1970/i.test(value)) jar[name] = v;
        else delete jar[name];
    }
}

async function get(url, options = {}) {
    await ready;
    for (let hop = 0; hop < 5; hop++) {
        const sent = new Headers(options.headers);
        const ours = new URL(url).origin === SITE;
        if (ours && cookieHeader()) sent.set("cookie", cookieHeader());
        const res = await transport.request(new URL(url), options.method ?? "GET", options.body, sent);
        if (ours) saveCookies(res.headers);
        const headers = new Headers(res.headers);
        if (res.status >= 300 && res.status < 400 && headers.has("location")) {
            url = new URL(headers.get("location"), url).href;
            continue;
        }
        const body = [101, 204, 205, 304].includes(res.status) || options.method === "HEAD" ? null : res.body;
        return new Response(body, { status: res.status, statusText: res.statusText, headers });
    }
    throw new Error("too many redirects: " + url);
}

// site path if the URL belongs to the site, else null. location.origin counts too
// because script.js builds its links from it.
function sitePath(href) {
    const u = new URL(href, SITE + "/");
    const ours = u.origin === SITE || u.protocol === "file:" || u.origin === location.origin;
    return ours ? u.pathname + u.search + u.hash : null;
}

const cache = new Map();
function dataUrl(url) {
    if (!cache.has(url)) {
        cache.set(url, get(url).then(async (res) => {
            if (!res.ok) throw new Error(res.status + " " + url);
            const blob = await res.blob();
            return new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.readAsDataURL(blob);
            });
        }).catch((e) => { console.warn(e); cache.delete(url); return url; }));
    }
    return cache.get(url);
}

async function inlineCss(css, base) {
    const found = [...css.matchAll(/url\(\s*(['"]?)(?!data:)([^'")]+)\1\s*\)/g)];
    for (const [whole, , ref] of found) {
        const u = new URL(ref, base);
        if (u.origin !== SITE) continue;
        // r13.ttf is only the fallback for the woff2, don't download both
        if (u.pathname.endsWith(".ttf")) continue;
        css = css.replace(whole, () => `url("__${u.pathname}__")`);
        const data = await dataUrl(u.href);
        css = css.replace(`__${u.pathname}__`, () => data);
    }
    return css;
}

// the chat navigates by script; location can't be overridden, so point it at bsLoc
// the proxy page's scripts: use our transport, and a worker/prefix under our own folder
const SW = ["navigator.serviceWorker", "bsLoc.sw"];
const PATCHES = {
    "/sjp/register-sw.js": [SW, ['"./sw.js"', 'bsLoc.dir + "sw.js"']],
    "/sjp/cont/cont.api.js": [SW, ["e.source instanceof ServiceWorker&&", "e.source&&"]],
    "/sjp/index.js": [
        SW,
        ['const { default: LibcurlClient } = await import("/sjp/lcurl/index.mjs");', ""],
        ["new LibcurlClient({ wisp: wispUrl })", "parent.bsFrameTransport(window)"],
        ['"/sjp/edu/"', 'bsLoc.dir + "edu/"'],
        ['"/sjp/sj/sj.js"', 'bsLoc.dir + "sjp/sj/sj.js"'],
        ['"/sjp/dark-inject.js"', 'bsLoc.dir + "sjp/dark-inject.js"'],
        ["`${location.pathname}?goto=", "`${bsLoc.app}#/sjp/?goto="],
        ['history.replaceState(null, "", location.pathname);', ""],
        ["new URL(location.href)", "new URL(bsLoc.href)"],
    ],
};
function patch(js, path) {
    for (const [from, to] of PATCHES[path] ?? []) {
        if (!js.includes(from)) console.warn("patch no longer matches", path, from);
        js = js.replaceAll(from, () => to);
    }
    return js;
}

const relocate = (js, url) => new URL(url).pathname.startsWith("/vortex/")
    ? js.replace(/\blocation\.(href|pathname|search|replace|assign)\b/g, "bsLoc.$1")
        // socket.io can't work out a host from a file:// page, and XHR polling would skip libcurl
        .replace(/\bio\(\{/, `io("${SITE}", { transports: ["websocket"],`)
    : patch(js, new URL(url).pathname);

async function inlineImports(js, url) {
    js = relocate(js, url);
    for (const [whole, lead, ref] of [...js.matchAll(/^(\s*(?:import|export)\b[^'"\n]*?)["'](\.{1,2}\/[^'"]+)["']/gm)]) {
        const u = new URL(ref, url).href;
        const source = await inlineImports(await (await get(u)).text(), u);
        const data = "data:text/javascript;charset=utf-8," + encodeURIComponent(source);
        js = js.replace(whole, () => `${lead}"${data}"`);
    }
    return js;
}

async function build(html, base) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const abs = (ref) => new URL(ref, base);
    const jobs = [];
    for (const el of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
        const u = abs(el.getAttribute("href"));
        if (u.origin !== SITE) continue;
        jobs.push(get(u.href).then((r) => r.text()).then(async (css) => {
            const style = doc.createElement("style");
            style.textContent = await inlineCss(css, u.href);
            el.replaceWith(style);
        }));
    }
    for (const el of doc.querySelectorAll("style")) {
        jobs.push(inlineCss(el.textContent, base).then((css) => (el.textContent = css)));
    }
    const deferred = [];
    for (const el of doc.querySelectorAll("script[src]")) {
        const u = abs(el.getAttribute("src"));
        // index.js is the decoy-page swapper; load() already does that mapping
        if (u.origin === SITE && u.pathname === "/index.js") { el.remove(); continue; }
        if (u.origin !== SITE) { el.setAttribute("src", u.href); continue; }
        // defer is ignored on inline scripts, so move those to the end of body
        if (el.defer) deferred.push(el);
        jobs.push(get(u.href).then((r) => r.text()).then((js) => inlineImports(js, u.href)).then((js) => {
            el.removeAttribute("src");
            el.textContent = js.replace(/<\/script/gi, "<\\/script");
        }));
    }
    for (const el of doc.querySelectorAll('img[src], link[rel~="icon"][href]')) {
        const attr = el.tagName === "IMG" ? "src" : "href";
        const u = abs(el.getAttribute(attr));
        if (u.origin === SITE) jobs.push(dataUrl(u.href).then((d) => el.setAttribute(attr, d)));
    }
    for (const el of doc.querySelectorAll("script:not([src])")) el.textContent = relocate(el.textContent, base);
    await Promise.all(jobs);
    for (const el of deferred) doc.body.appendChild(el);

    const baseEl = doc.querySelector("base") || doc.createElement("base");
    baseEl.setAttribute("href", base);
    const hook = doc.createElement("script");
    // nested frames (the clock) sit one level deeper
    hook.textContent = "{const s=parent.bsFetch?parent:parent.parent;window.fetch=s.bsFetch(window.fetch.bind(window),()=>document.baseURI);window.bsLoc=s.bsLocation(document.baseURI);window.WebSocket=s.bsSocket(window.WebSocket);history.back=s.bsBack;}";
    doc.head.prepend(baseEl, hook);
    return "<!doctype html>" + doc.documentElement.outerHTML;
}

window.bsTransport = { request: async (...args) => { await ready; return transport.request(...args); } };
window.bsLocation = (base) => {
    const u = new URL(base);
    const go = (to) => load(sitePath(new URL(to, base).href) ?? "/");
    return { get href() { return base; }, set href(to) { go(to); }, pathname: u.pathname, search: u.search, replace: go, assign: go, app, dir, sw: outer.navigator.serviceWorker };
};
// sockets to the site go through libcurl, anything else stays native
window.bsSocket = (Native) => function (url, protocols) {
    const u = new URL(url, SITE);
    if (u.host !== new URL(SITE).host) return new Native(url, protocols);
    u.protocol = "wss:";
    return new libcurl.WebSocket(u.href, [].concat(protocols ?? []), { headers: { Cookie: cookieHeader(), Origin: SITE } });
};
// Threaded games need SharedArrayBuffer, so isolation headers. The site sends them, but a page
// written into a frame loses them, so sw.js serves those games and asks this page for the bytes.
const PORTS = "/games/ports/";
if (location.protocol.startsWith("http")) outer.navigator.serviceWorker?.addEventListener("message", async (e) => {
    const { path, method, range } = e.data?.bsFile ?? {};
    if (!path?.startsWith(PORTS)) return;
    const port = e.ports[0];
    try {
        // libcurl.js waits for a body on HEAD and fails, so ask for one byte and report the full size
        const head = method === "HEAD";
        const res = await get(SITE + path, { headers: head ? { range: "bytes=0-0" } : range ? { range } : {} });
        if (head) {
            const size = res.headers.get("content-range")?.split("/")[1];
            if (size) res.headers.set("content-length", size);
            res.headers.delete("content-range");
            res.body?.cancel();
            port.postMessage({ status: res.status === 206 ? 200 : res.status, headers: [...res.headers], body: null });
            return;
        }
        const body = res.body;
        port.postMessage({ status: res.status, headers: [...res.headers], body }, body ? [body] : []);
    } catch (err) {
        port.postMessage({ error: String(err) });
    }
});
// true once the frame is loading the game, false if it needs no isolation or can't get it
window.bsIsolated = async (url, headers, frame) => {
    const wanted = headers.has("cross-origin-opener-policy") && headers.has("cross-origin-embedder-policy");
    if (!wanted || !url.startsWith(PORTS) || !(await canProxy)) return false;
    const reg = await outer.navigator.serviceWorker.register(dir + "sw.js");
    const worker = reg.active ?? reg.waiting ?? reg.installing;
    if (worker.state !== "activated") await new Promise((r) => worker.addEventListener("statechange", () => worker.state === "activated" && r()));
    frame.src = new URL(dir + url.slice(1), app).href; // absolute: the frame's <base> is the real site
    return true;
};
// streams must belong to the frame's realm: the proxy checks instanceof before transferring
window.bsFrameTransport = (win) => ({
    init: () => ready,
    ready: true,
    meta: async () => {},
    connect: (...args) => transport.connect(...args),
    request: async (...args) => {
        const res = await transport.request(...args);
        if (!res.body?.getReader) return res;
        const reader = res.body.getReader();
        const body = new win.ReadableStream({
            async pull(c) {
                const { done, value } = await reader.read();
                if (done) c.close();
                else c.enqueue(value);
            },
            cancel: (reason) => reader.cancel(reason),
        });
        return { ...res, body };
    },
});
window.bsFetch = (frameFetch, base) => (input, options) => {
    const url = new URL(input?.url ?? input, base());
    const path = sitePath(url.href);
    return path === null ? frameFetch(input, options) : get(SITE + path, options);
};
window.bsBack = () => {
    history_.pop();
    load(history_.pop() || "/");
};

function write(frame, html) {
    const d = frame.contentDocument;
    d.open();
    d.write(html);
    d.close();
}

// hooks that must go on after document.open(), which wipes listeners
function wire(frame) {
    const win = frame.contentWindow;
    const d = frame.contentDocument;
    win.addEventListener("click", (e) => {
        const a = e.target.closest?.("a[href]");
        if (!a || a.getAttribute("href").startsWith("#") || /^(mailto|javascript|blob|data):/.test(a.href)) return;
        e.preventDefault();
        e.stopImmediatePropagation(); // beats script.js's about:blank opener
        const path = sitePath(a.href);
        if (path === null) nativeOpen(a.href);
        else isExternal(path).then((ext) => (ext ? nativeOpen(SITE + path) : load(path)));
    }, true);
    // plain forms (no script handling them) would navigate to the real site
    win.addEventListener("submit", (e) => {
        if (e.defaultPrevented) return;
        const path = sitePath(new URL(e.target.getAttribute("action") || "", d.baseURI).href);
        if (path === null) return;
        e.preventDefault();
        // OAuth redirects back to the real origin, so it can't run in here
        if (/\/auth\//.test(path)) nativeOpen(SITE + path);
        else load(path);
    });
    // things the page adds after load (settings icon, clock iframe)
    const fix = (el) => {
        if (el.tagName !== "IMG" && el.tagName !== "IFRAME") return;
        const src = el.getAttribute("src");
        if (!src || /^(data|blob|about):/.test(src)) return;
        const u = new URL(src, d.baseURI);
        if (u.origin !== SITE) return;
        if (el.tagName === "IMG") dataUrl(u.href).then((data) => data !== u.href && (el.src = data));
        else if (el.id !== "game-frame") {
            el.removeAttribute("src");
            get(u.href).then((r) => r.text()).then((h) => build(h, u.href)).then((h) => (el.srcdoc = h));
        }
    };
    d.querySelectorAll("img, iframe").forEach(fix);
    new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        fix(n);
        n.querySelectorAll("img, iframe").forEach(fix);
    }))).observe(d.documentElement, { childList: true, subtree: true });
}

const nativeOpen = (url) => window.open(url, "_blank", "noopener");

let navigation = 0;
async function load(path) {
    const mine = ++navigation;
    const status = document.getElementById("status");
    status.textContent = "Loading...";
    status.hidden = false;
    try {
        const url = new URL(path, SITE);
        // the root pages are a decoy; the real ones are act*.html (see /index.js)
        const real = { "/": "/actindex.html", "/index.html": "/actindex.html", "/others.html": "/actothers.html" }[url.pathname];
        if (real) url.pathname = real;
        const games = /^\/games\/(index\.html)?$/.test(url.pathname);
        let html, base = url.href;
        if (games) {
            html = GAMES_HTML;
            base = SITE + "/games/";
        } else {
            let res = await get(url.href);
            if (res.status === 404) res = await get(SITE + "/404.html");
            html = await build(await res.text(), base);
        }
        if (mine !== navigation) return;
        const frame = document.createElement("iframe"); // fresh window per page
        frame.id = "view";
        frame.allowFullscreen = true;
        document.getElementById("view").replaceWith(frame);
        write(frame, html);
        wire(frame);
        if (games) frame.contentWindow.setWispServer = setWispServer;
        history_.push(path);
        document.title = frame.contentDocument.title || "BestSpark's Site";
        status.hidden = true;
    } catch (e) {
        console.error(e);
        status.textContent = "Couldn't load " + path + ": " + e.message + " (click to change wisp server)";
        status.onclick = setWispServer;
    }
}

function setWispServer() {
    const wisp = prompt("Type your wisp server URL here...", server);
    if (!wisp) return;
    localStorage.setItem("wispServer", wisp);
    outer.location.reload();
}

// #/some/page opens straight there; the proxy's "new tab" uses it
load(outer.location.hash.slice(1) || "/");
