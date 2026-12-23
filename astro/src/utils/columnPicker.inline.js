// ACC-2026-0454 ('hide-columns'): inlined by ColumnPickerTools.astro as `(<this>)(document, root)` (utils/columnPicker.ts
// columnPickerScript), so it is plain browser JS, read with ?raw: no imports, no build step, no outer names. `root` is the
// picker's own markup, which sits just above the board's table.
//
// It runs before the table is parsed, so a remembered choice is applied as soon as the header is there and the page never
// paints with the columns first. Columns are named by what their header says (or its data-col), never by position, because
// a season, a flag or a sort changes which columns a board has. The hiding is one <style> of nth-child rules, so a print,
// a screenshot and a table an island redraws all follow it.
//
// The choice is kept per board in this browser and written to ?hide=, so a copied link shows the same columns. A link's
// ?hide= wins over the browser's own choice and is not remembered until the reader changes something.
(function (doc, root) {
    var win = doc.defaultView;
    var PARAM = 'hide';
    var STORE = 'gop-hidden-columns:' + root.dataset.board;
    var selector = root.dataset.table;
    var lock = (root.dataset.lock || '').split(',').map(Number);
    var button = root.querySelector('[data-columns-button]');
    var menu = root.querySelector('[data-columns-list]');
    var showAll = root.querySelector('[data-columns-all]');
    var hideAll = root.querySelector('[data-columns-none]');
    var style = null;
    var spans = new WeakMap(); // a group heading -> the colspan it was rendered with
    var spanned = false;
    var items = [];
    var signature = '';

    function read(raw) {
        return Array.isArray(raw) ? raw.filter(function (k) { return typeof k === 'string' && /^[\w-]+$/.test(k); }) : [];
    }
    function stored() {
        try { return read(JSON.parse(win.localStorage.getItem(STORE))); } catch { return []; }
    }
    function linked() {
        var v = new win.URL(win.location.href).searchParams.get(PARAM);
        return v === null ? null : read(v.split('.'));
    }
    var hidden = new Set(linked() || stored());

    function table() {
        if (selector) return doc.querySelector(selector);
        return Array.prototype.find.call(doc.querySelectorAll('table'), function (t) {
            return root.compareDocumentPosition(t) & win.Node.DOCUMENT_POSITION_FOLLOWING;
        }) || null;
    }
    function labelOf(th) {
        var copy = th.cloneNode(true);
        copy.querySelectorAll('button, i, [aria-hidden="true"]').forEach(function (n) { n.remove(); });
        return copy.textContent.replace(/\s+/g, ' ').trim();
    }
    function keyOf(th, label) {
        var named = th.querySelector('[data-col]');
        if (named) return named.getAttribute('data-col');
        return label.toLowerCase().replace(/%/g, ' pct ').replace(/\+/g, ' plus ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    }
    function isSorted(th) {
        var aria = th.getAttribute('aria-sort');
        return (aria !== null && aria !== 'none') || th.querySelector('i.bi-arrow-down:not([hidden]), i.bi-arrow-up:not([hidden])') !== null;
    }

    // The header as a grid: for each column its heading cell, the group heading above it, and every header cell over it.
    function grid(t) {
        var rows = Array.from(t.tHead ? t.tHead.rows : []);
        var at = rows.map(function () { return []; });
        rows.forEach(function (tr, r) {
            var c = 0;
            Array.from(tr.cells).forEach(function (th, child) {
                while (at[r][c]) c++;
                if (!spans.has(th)) spans.set(th, th.colSpan);
                var cell = { th: th, row: r + 1, child: child + 1, span: spans.get(th), from: c };
                for (var y = r; y < Math.min(rows.length, r + th.rowSpan); y++) for (var x = c; x < c + cell.span; x++) at[y][x] = cell;
                c += cell.span;
            });
        });
        return at;
    }

    // One item per column a reader can hide. The rank and the name stay (and what the board says it ranks by, data-lock);
    // so does the sorted column, since a ranked board without it says nothing. A phone's copy of the sorted column
    // (d-md-none, beside the name) is the same item as the original.
    function columns(at) {
        var last = at[at.length - 1] || [];
        var labels = last.map(function (cell) { return labelOf(cell.th); });
        var ranked = /(^|\s)(rk|#)$/i.test(labels[0] || '');
        var name = ranked ? labels.findIndex(function (l, i) { return i > 0 && l !== 'Season'; }) : 0;
        var found = [];
        var byKey = new Map();
        last.forEach(function (cell, i) {
            if (i === 0 || i === name) return;
            var key = keyOf(cell.th, labels[i]);
            if (!key) return;
            var phone = cell.th.classList.contains('d-md-none');
            var item = byKey.get(key);
            if (item && !item.phone && !phone) {
                for (var n = 2; byKey.has(key + '-' + n);) n++;
                key += '-' + n;
                item = null;
            }
            if (!item) {
                var over = at[0][i] !== cell ? labelOf(at[0][i].th) : '';
                item = { key: key, label: labels[i], group: over, at: [], ths: [], phone: true, kept: false };
                byKey.set(key, item);
            }
            // the original's place in the list, not the phone copy's
            if (!phone) { item.phone = false; found.push(item); }
            item.at.push(i);
            item.ths.push(cell.th);
            item.kept = item.kept || lock.includes(i + 1) || isSorted(cell.th);
        });
        return found;
    }

    function apply() {
        var t = table();
        if (!t) return;
        var at = grid(t);
        items = columns(at);
        var gone = new Set();
        items.forEach(function (it) { if (hidden.has(it.key) && !it.kept) it.at.forEach(function (i) { gone.add(i); }); });
        if (!selector) t.setAttribute('data-hide-columns', '');
        var scope = ':is(' + (selector || 'table[data-hide-columns]') + ')';
        var rules = [];
        gone.forEach(function (i) { rules.push(scope + ' > :is(tbody, tfoot) > tr > :nth-child(' + (i + 1) + ')'); });
        new Set(at.flat()).forEach(function (cell) {
            var left = 0;
            for (var x = cell.from; x < cell.from + cell.span; x++) if (!gone.has(x)) left++;
            if (left === 0) rules.push(scope + ' > thead > tr:nth-child(' + cell.row + ') > :nth-child(' + cell.child + ')');
            else if (cell.th.colSpan !== left) cell.th.colSpan = left;
        });
        if (!style && rules.length) style = doc.head.appendChild(doc.createElement('style'));
        if (style) style.textContent = rules.length ? rules.join(',\n') + ' { display: none !important; }' : '';
        // a divider row spans the whole table: one that kept its width would leave an empty strip
        if (gone.size || spanned) {
            var width = (at[at.length - 1] || []).length - gone.size;
            Array.from(t.tBodies).forEach(function (body) {
                Array.from(body.rows).forEach(function (tr) {
                    if (tr.cells.length === 1 && (tr.cells[0].colSpan > 1 || spanned)) tr.cells[0].colSpan = width;
                });
            });
            spanned = true;
        }
        draw();
    }

    function draw() {
        var usable = items.filter(function (it) { return !it.kept; });
        root.classList.toggle('d-none', usable.length < 2);
        root.classList.remove('invisible');
        var now = JSON.stringify(items.map(function (it) { return [it.key, it.label, it.group, it.kept]; }));
        if (now !== signature) {
            signature = now;
            menu.textContent = '';
            var group = '';
            items.forEach(function (it, n) {
                if (it.group !== group && (group = it.group)) {
                    var head = menu.appendChild(doc.createElement('div'));
                    head.className = 'small text-muted mt-2';
                    head.textContent = group;
                }
                var row = menu.appendChild(doc.createElement('div'));
                row.className = 'form-check';
                var box = row.appendChild(doc.createElement('input'));
                box.type = 'checkbox';
                box.className = 'form-check-input';
                box.id = 'hide-columns-' + n;
                box.disabled = it.kept;
                box.dataset.key = it.key;
                var label = row.appendChild(doc.createElement('label'));
                label.className = 'form-check-label text-nowrap';
                label.htmlFor = box.id;
                label.textContent = it.label + (it.kept ? ' (sorted)' : '');
            });
        }
        var count = 0;
        menu.querySelectorAll('input').forEach(function (box) {
            var off = hidden.has(box.dataset.key) && !box.disabled;
            box.checked = !off;
            if (off) count++;
        });
        button.textContent = count ? count + (count === 1 ? ' column hidden' : ' columns hidden') : 'Hide columns';
        showAll.disabled = count === 0;
        hideAll.disabled = count === usable.length;
    }

    // ?hide= holds this board's hidden columns; the browser also keeps the ones this season or view does not have
    function link() {
        var url = new win.URL(win.location.href);
        var here = items.filter(function (it) { return hidden.has(it.key); }).map(function (it) { return it.key; });
        if (here.length) url.searchParams.set(PARAM, here.join('.'));
        else url.searchParams.delete(PARAM);
        if (url.href !== win.location.href) win.history.replaceState(win.history.state, '', url.href);
    }
    function save() {
        var present = new Set(items.map(function (it) { return it.key; }));
        var keep = stored().filter(function (k) { return !present.has(k); });
        hidden.forEach(function (k) { if (!keep.includes(k)) keep.push(k); });
        try {
            if (keep.length) win.localStorage.setItem(STORE, JSON.stringify(keep));
            else win.localStorage.removeItem(STORE);
        } catch { /* storage is blocked: the link still carries the choice */ }
        apply();
        link();
    }

    menu.addEventListener('change', function (e) {
        if (e.target.checked) hidden.delete(e.target.dataset.key);
        else hidden.add(e.target.dataset.key);
        save();
    });
    // a clicked button that turns disabled would drop the keyboard's place, so focus goes to its opposite
    showAll.addEventListener('click', function () {
        items.forEach(function (it) { hidden.delete(it.key); });
        save();
        hideAll.focus();
    });
    hideAll.addEventListener('click', function () {
        menu.querySelectorAll('.form-check:not(.d-none) input:not(:disabled)').forEach(function (box) { hidden.add(box.dataset.key); });
        save();
        showAll.focus();
    });
    // a column the board itself leaves out at this width (a phone) is not offered
    root.addEventListener('show.bs.dropdown', function () {
        if (style) style.disabled = true;
        items.forEach(function (it, n) {
            var shown = it.ths.some(function (th) { return win.getComputedStyle(th).display !== 'none'; });
            menu.querySelectorAll('.form-check')[n].classList.toggle('d-none', !shown);
        });
        if (style) style.disabled = false;
    });

    function start() { apply(); link(); }
    function ready() { var t = table(); return t !== null && t.tBodies.length > 0; }
    var began = false;
    var early = new win.MutationObserver(function () {
        if (began || !ready()) return;
        began = true;
        early.disconnect();
        start();
    });
    if (doc.readyState === 'loading') {
        early.observe(doc.documentElement, { childList: true, subtree: true });
        // again once every row is in: the divider rows come after the header
        doc.addEventListener('DOMContentLoaded', function () { early.disconnect(); start(); watch(); });
    } else {
        start();
        watch();
    }
    // a board an island redraws (NBA leaders) can change its columns: follow it
    function watch() {
        var island = selector && table() && table().closest('astro-island');
        if (island) new win.MutationObserver(apply).observe(island, { childList: true, subtree: true, characterData: true });
    }
})
