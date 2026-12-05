// ACC-2026-0153 ('image-fallback'): inlined by Footer.astro as `(<this>)(document, FALLBACK_SRC)` (utils/imageFallback.ts
// imageFallbackScript), so it is plain browser JS, read with ?raw: no imports, no build step, no outer names.
//
// An <img> gets the art when it fails to load, or when it loaded ESPN's generic art (default-team-logo, nophoto).
// Which art comes from its data-fallback ("team" | "player"), else from its URL (an ESPN /teamlogos/ or /headshots/
// path, or a site-hosted WNBA logo); any other image is left alone. Each image is swapped at most once: if the art
// itself fails, the image stays as it is, with no loop. The box keeps its size because the image keeps its width/height
// and classes, and the art has a viewBox, so it centres in any box (the silhouette is in ESPN's 350:254 headshot ratio,
// so a slot with only a width keeps its height). Images that failed before this ran (it runs from the Footer, after
// them) are found by a sweep. It also marks <html data-image-fallback> so canvas code (canvasFallback) knows the art
// is on.
(function (doc, art) {
    var GENERIC = /default-team-logo|\/headshots\/nophoto\.png/;
    function kindOf(img) {
        var hint = img.getAttribute('data-fallback');
        if (hint === 'team' || hint === 'player') return hint;
        var src = img.getAttribute('src') || '';
        if (/\/teamlogos\/|\/assets\/img\/wnba\//.test(src)) return 'team';
        if (/\/headshots\//.test(src)) return 'player';
        return null;
    }
    function swap(img) {
        if (img.hasAttribute('data-fallback-shown')) return; // the art itself failed: stop here
        var kind = kindOf(img);
        if (!kind) return;
        img.setAttribute('data-fallback-shown', kind);
        // a srcset or a <picture>'s <source> would win over src
        img.removeAttribute('srcset');
        var pic = img.parentElement;
        if (pic && pic.tagName === 'PICTURE') pic.querySelectorAll('source').forEach(function (s) { s.remove(); });
        // DarkModeLogos paints a dark logo with `content: url(...)` (!important for SPECIAL_IMAGES), which would win
        img.style.setProperty('content', 'normal', 'important');
        img.src = art[kind];
    }
    function isImg(t) { return !!t && t.tagName === 'IMG'; }
    // A logo can be painted by DarkModeLogos' `content: url(...)` (the dark logo, or a SPECIAL_IMAGES logo in either
    // scheme); a 404 there fires no event on the <img>. Load each such URL once per image: if it fails, drop the
    // content so the src shows (and if that fails too, the error listener puts the art in). Run for the page's logos
    // now, for a logo an island adds later when it loads, and again when the viewer switches to dark, since the dark
    // rules only apply then.
    var win = doc.defaultView;
    function probe(img) {
        if (!win || !win.getComputedStyle || !kindOf(img)) return;
        var m = /^url\("?(.*?)"?\)$/.exec(win.getComputedStyle(img).content || '');
        if (!m || img.__fallbackProbed === m[1]) return;
        img.__fallbackProbed = m[1];
        var test = new win.Image();
        test.onerror = function () { img.style.setProperty('content', 'normal', 'important'); };
        test.src = m[1];
    }
    function probeAll() { doc.querySelectorAll('img').forEach(probe); }
    doc.documentElement.setAttribute('data-image-fallback', '');
    doc.addEventListener('error', function (e) { if (isImg(e.target)) swap(e.target); }, true);
    doc.addEventListener('load', function (e) {
        if (!isImg(e.target)) return;
        if (GENERIC.test(e.target.getAttribute('src') || '')) swap(e.target);
        else probe(e.target);
    }, true);
    doc.querySelectorAll('img').forEach(function (img) {
        var src = img.getAttribute('src') || '';
        if (src && img.complete && (img.naturalWidth === 0 || GENERIC.test(src))) swap(img);
    });
    probeAll();
    var dark = win && win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)');
    if (dark && dark.addEventListener) dark.addEventListener('change', function (e) { if (e.matches) probeAll(); });
})
