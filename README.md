# whole-singlefile

One file that browses all of bestspark.org over wisp (libcurl.js). Pages are fetched live.
The games page comes from `../stupid-singlefile/post-wisp/singlefile`; `build.py` patches its bugs on the way in.

Build: `python3 build.py` (needs bestspark.org to be up) writes:

- `whole-site.html`: open it locally or host it.
- `whole-site.svg`: the same page for jsDelivr, which serves HTML as text.
- `sw.js`: put it next to either file on an http(s) host. It makes Scramjet (`/sjp/`) work inside the page, and serves games that the site sends COOP/COEP for, so they stay isolated.

Without `sw.js`, or from `file://`, Scramjet opens on bestspark.org in a new tab. Ultraviolet (`/pxy/`) always does.
`#/some/page` on the end of the URL opens that page directly.
