// sw.js adds this to games the site sends isolation headers for.

// Framed isolation (Document-Isolation-Policy) is Chromium only; a tab gets it from COOP/COEP.
if (!crossOriginIsolated && top !== window) {
    window.stop();
    document.documentElement.innerHTML = `<body style="margin:0;height:100vh;display:grid;place-content:center;gap:16px;text-align:center;background:#000;color:#fff;font:16px sans-serif">
        <p>This browser can only run this game in its own tab.<br>Keep this tab open: it loads the game's files.</p>
        <a target="_blank" rel="noopener" style="color:#f55">Open game in new tab</a>`;
    document.querySelector("a").href = location.href;
}

// A page's synchronous XHR never reaches a service worker, but a worker's does, so
// ranged reads run there and come back in shared memory.
if (crossOriginIsolated) {
    const worker = new Worker("SCOPE" + "sync-xhr-worker.js");
    const { open, send, setRequestHeader } = XMLHttpRequest.prototype;
    const SCOPE_URL = new URL("SCOPE", location.origin).href;
    XMLHttpRequest.prototype.open = function (method, url, async = true, ...rest) {
        const href = new URL(url, document.baseURI).href;
        this.syncUrl = !async && method === "GET" && href.startsWith(SCOPE_URL) ? href : null;
        return open.call(this, method, url, async, ...rest);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        if (name.toLowerCase() === "range") this.syncRange = value;
        return setRequestHeader.call(this, name, value);
    };
    XMLHttpRequest.prototype.send = function (body) {
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(this.syncRange) ?? [];
        if (!this.syncUrl || !end) return send.call(this, body);
        const state = new Int32Array(new SharedArrayBuffer(8)); // [status, length]
        const bytes = new Uint8Array(new SharedArrayBuffer(end - start + 1));
        worker.postMessage({ url: this.syncUrl, range: this.syncRange, state, bytes });
        // a page may not Atomics.wait, so spin: the caller asked to block anyway
        const giveUp = performance.now() + 60000;
        while (!Atomics.load(state, 0) && performance.now() < giveUp);
        const text = new TextDecoder("x-user-defined").decode(bytes.slice(0, state[1]));
        Object.defineProperty(this, "status", { value: Math.max(0, state[0]) });
        Object.defineProperty(this, "responseText", { value: text });
    };
}
