onmessage = ({ data: { url, range, state, bytes } }) => {
    let status = -1;
    try {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", url, false);
        xhr.responseType = "arraybuffer";
        xhr.setRequestHeader("Range", range);
        xhr.send();
        const got = new Uint8Array(xhr.response);
        if (got.length <= bytes.length) {
            bytes.set(got);
            state[1] = got.length;
            status = xhr.status;
        }
    } catch {}
    Atomics.store(state, 0, status);
};
