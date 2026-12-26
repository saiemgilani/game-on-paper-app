// ACC-2026-0153 ('image-fallback'): inlined by Footer.astro as `(<this>)(document, FALLBACK_SRC)` (utils/imageFallback.ts
// imageFallbackScript), so it is plain browser JS, read with ?raw: no imports, no build step, no outer names.
//
// An <img> gets the art when it fails to load, or when it loaded ESPN's generic art (default-team-logo, nophoto).
// Which art comes from its data-fallback ("team" | "player"), else from its URL (an ESPN /teamlogos/ or /headshots/
// path, or a site-hosted WNBA logo); any other image is left alone. If the art itself fails, the image stays as it is,
// with no loop; if an island later gives the same <img> another src and it loads, the swap is undone. The box keeps its
// size because the image keeps its width/height and classes, and the art has a viewBox, so it centres in any box (the
// silhouette is in ESPN's 350:254 headshot ratio, so a slot with only a width keeps its height). Images that failed
// before this ran (it runs from the Footer, after them) are found by a sweep. It also marks <html data-image-fallback>
// so canvas code (canvasFallback) knows the art is on.
//
// DarkModeLogos paints some logos with `content: url(...)` (the dark logo, or a SPECIAL_IMAGES logo in either scheme),
// and the <img> then shows that file, not its src. A 404 there fires no event on the <img>, so each such URL is loaded
// once (`check`): if it fails, the content is dropped so the src shows. That runs for the page's logos now, for a logo
// as it loads (an island's included), and again when the viewer switches to dark, since the dark rules only apply then.
// A logo whose src fails while its content: url() loads keeps showing that content, until a scheme change drops it.
(function (doc, art) {
    var GENERIC = /default-team-logo|\/headshots\/nophoto\.png/;
    var win = doc.defaultView;
    var seen = Object.create(null); // url -> true | false | [callbacks while it loads]
    function kindOf(img) {
        var hint = img.getAttribute('data-fallback');
        if (hint === 'team' || hint === 'player') return hint;
        var src = img.getAttribute('src') || '';
        if (/\/teamlogos\/|\/assets\/img\/wnba\//.test(src)) return 'team';
        if (/\/headshots\//.test(src)) return 'player';
        return null;
    }
    function contentUrl(img) {
        if (!win || !win.getComputedStyle) return null;
        var m = /^url\("?(.*?)"?\)$/.exec(win.getComputedStyle(img).content || '');
        return m && m[1];
    }
    function check(url, cb) {
        if (!url) return cb(false);
        var s = seen[url];
        if (s === true || s === false) return cb(s);
        if (s) return s.push(cb);
        seen[url] = [cb];
        var test = new win.Image();
        function done(ok) { var cbs = seen[url]; seen[url] = ok; cbs.forEach(function (f) { f(ok); }); }
        test.onload = function () { done(true); };
        test.onerror = function () { done(false); };
        test.src = url;
    }
    function probe(img) {
        var url = kindOf(img) && contentUrl(img);
        if (url) check(url, function (ok) { if (!ok) img.style.setProperty('content', 'normal', 'important'); });
    }
    function swap(img) {
        var kind = kindOf(img);
        if (!kind || img.getAttribute('src') === art[kind]) return; // the art itself failed: stop here
        var src = img.getAttribute('src');
        // A board's dark source may be missing while the light image still works.
        // Removing the source makes the browser retry src once. A second error goes to the shield.
        var picture = img.parentElement;
        if (img.getAttribute('data-fallback') === 'team' && picture && picture.tagName === 'PICTURE' &&
            img.currentSrc && img.currentSrc !== img.src && picture.querySelector('source')) {
            picture.querySelectorAll('source').forEach(function (s) { s.remove(); });
            return;
        }
        var url = contentUrl(img);
        img.__fallbackPending = true; // a scheme change before the check answers decides again (it may never answer)
        check(url, function (ok) {
            if (img.getAttribute('src') !== src) return; // an island gave it another src (or the art) meanwhile
            // the scheme changed while that logo loaded, so it may no longer cover the failed src: decide again
            if (contentUrl(img) !== url) return swap(img);
            img.__fallbackPending = false;
            img.__fallbackSrcFailed = ok; // its content: url() logo shows and loaded: try again if the scheme changes
            if (ok) return;
            img.setAttribute('data-fallback-shown', kind);
            // a srcset or a <picture>'s <source> would win over src
            img.removeAttribute('srcset');
            var pic = img.parentElement;
            if (pic && pic.tagName === 'PICTURE') pic.querySelectorAll('source').forEach(function (s) { s.remove(); });
            // DarkModeLogos' content: url() (!important for SPECIAL_IMAGES) would win over the art
            img.style.setProperty('content', 'normal', 'important');
            img.src = art[kind];
        });
    }
    function isImg(t) { return !!t && t.tagName === 'IMG'; }
    function probeAll() { doc.querySelectorAll('img').forEach(probe); }
    doc.documentElement.setAttribute('data-image-fallback', '');
    doc.addEventListener('error', function (e) { if (isImg(e.target)) swap(e.target); }, true);
    doc.addEventListener('load', function (e) {
        var img = e.target;
        if (!isImg(img)) return;
        var src = img.getAttribute('src') || '';
        var shown = img.getAttribute('data-fallback-shown');
        img.__fallbackSrcFailed = img.__fallbackPending = false; // this src loaded: an earlier failure is not its own
        if (shown && src !== art[shown]) { // an island gave this <img> another team or player, and it loaded
            img.removeAttribute('data-fallback-shown');
            img.style.removeProperty('content');
        }
        if (GENERIC.test(src)) swap(img);
        else probe(img);
    }, true);
    doc.querySelectorAll('img').forEach(function (img) {
        var src = img.getAttribute('src') || '';
        if (src && img.complete && (img.naturalWidth === 0 || GENERIC.test(src))) swap(img);
    });
    probeAll();
    var dark = win && win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)');
    if (dark && dark.addEventListener) dark.addEventListener('change', function (e) {
        if (e.matches) probeAll();
        doc.querySelectorAll('img').forEach(function (img) { if (img.__fallbackSrcFailed || img.__fallbackPending) swap(img); });
    });
})
