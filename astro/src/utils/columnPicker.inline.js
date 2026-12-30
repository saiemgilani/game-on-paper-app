// ACC-2026-0454 ('hide-columns'): inlined by ColumnPickerTools.astro as `(<this>)(document, root)` (utils/columnPicker.ts
// columnPickerScript), so it is plain browser JS, read with ?raw: no imports, no build step, no outer names. `root` is the
// picker's own markup, which sits above the board's table: right over it, or in the board's row of menus.
//
// It runs before the table is parsed, so a remembered choice is applied as soon as the header is there and the page never
// paints with the columns first. Columns are named by what their header says (or its data-col), never by position, because
// a season, a flag or a sort changes which columns a board has. The hiding is one <style> of nth-child rules, so a print,
// a screenshot and a table an island redraws all follow it.
//
// The choice is kept per board in this browser and written to ?hide=, so a copied link shows the same columns. A link's
// ?hide= wins over the browser's own choice for the rest of the visit (sessionStorage: the board's own menus drop it from
// the address), and becomes the browser's own only once the reader changes something. A page of the history the picker has
// already handled is marked in history.state: its ?hide= is what was hidden then, so Back shows today's choice instead.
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
    // the lasting choice (localStorage) or this visit's (sessionStorage); null when there is none
    function recall(where) {
        try {
            var raw = win[where].getItem(STORE);
            if (raw === null) return null;
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? read(parsed) : null;
        } catch { kept = false; return null; }
    }
    // false when the browser blocks storage: the link is then the only record, so it is always followed
    function remember(where, keys) {
        try {
            if (keys) win[where].setItem(STORE, JSON.stringify(keys));
            else win[where].removeItem(STORE);
            return true;
        } catch { return false; }
    }
    function handled() { return !!win.history.state && win.history.state[STORE] === true; }
    function linked() {
        var v = new win.URL(win.location.href).searchParams.get(PARAM);
        return v === null ? null : read(v.split('.'));
    }
    // Opening a shared board is read-only for the browser's saved columns.
    // Never probe writes by replacing or deleting another tab's record.
    var kept = true;
    var explicitClear = false;
    function choice() {
        var session = recall('sessionStorage');
        var saved = recall('localStorage');
        var sent = kept && handled() ? null : linked();
        if (sent && !remember('sessionStorage', sent)) kept = false;
        // Keep ?hide= across reloads when the link is the only record of Show all.
        explicitClear = !kept && sent !== null && sent.length === 0;
        return new Set(sent || session || saved || []);
    }
    var hidden = choice();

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
        var name = root.dataset.name ? Number(root.dataset.name) - 1 : ranked ? labels.findIndex(function (l, i) { return i > 0 && l !== 'Season'; }) : 0;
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
        if (!t) { root.classList.add('d-none'); return; }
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

    var expanded = false;
    function draw() {
        var focused = doc.activeElement;
        var key = menu.contains(focused) && focused.dataset.key;
        var usable = items.filter(function (it) { return !it.kept; });
        root.classList.toggle('d-none', usable.length < 2);
        root.classList.remove('invisible');
        var now = JSON.stringify(items.map(function (it) { return [it.key, it.label, it.group, it.kept]; }));
        if (now !== signature) {
            signature = now;
            menu.textContent = '';
            var group = null;
            var section = null;
            items.forEach(function (it, n) {
                if (it.group !== group) {
                    // a column outside any group, after one: a line, so it doesn't read as part of the group above
                    if (!it.group && section) menu.appendChild(doc.createElement('hr')).className = 'dropdown-divider';
                    group = it.group;
                    section = menu.appendChild(doc.createElement('div'));
                    if (group) {
                        // two groups can name their columns alike (offense and defense), so a screen reader hears the group
                        section.setAttribute('role', 'group');
                        section.setAttribute('aria-labelledby', 'hide-columns-group-' + n);
                        var head = section.appendChild(doc.createElement('div'));
                        head.id = 'hide-columns-group-' + n;
                        head.className = 'small text-muted mt-2';
                        head.textContent = group;
                    }
                }
                var row = section.appendChild(doc.createElement('div'));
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
        if (expanded) updateChoices();
        var count = 0;
        menu.querySelectorAll('input').forEach(function (box) {
            var off = hidden.has(box.dataset.key) && !box.disabled;
            box.checked = !off;
            if (off) count++;
        });
        button.textContent = count ? count + (count === 1 ? ' column hidden' : ' columns hidden') : 'Hide columns';
        // a hidden column this board lacks counts too: Show all is the only way to let go of it
        showAll.disabled = hidden.size === 0;
        // only what this width offers counts: a phone can't untick a column it doesn't list
        hideAll.disabled = menu.querySelector('.form-check:not(.d-none) input:not(:disabled):checked') === null;
        if (key) {
            var next = Array.from(menu.querySelectorAll('.form-check:not(.d-none) input:not(:disabled)'))
                .find(function (box) { return box.dataset.key === key; });
            if (next !== focused) (next || button).focus();
        } else if ((focused === hideAll && hideAll.disabled) || (focused === showAll && showAll.disabled)) {
            button.focus();
        }
    }

    // ?hide= holds every hidden column, the ones here in the board's order: one this season or view does not have may be
    // on the board the link's next reader picks
    function link() {
        var url = new win.URL(win.location.href);
        var here = items.map(function (it) { return it.key; });
        var keys = here.filter(function (k) { return hidden.has(k); }).concat(Array.from(hidden).filter(function (k) { return !here.includes(k); }));
        if (keys.length || explicitClear) url.searchParams.set(PARAM, keys.join('.'));
        else url.searchParams.delete(PARAM);
        if (url.href === win.location.href && handled() === kept) return;
        var state = Object.assign({}, win.history.state);
        if (kept) state[STORE] = true;
        else delete state[STORE];
        try {
            win.history.replaceState(state, '', url.href);
        } catch (error) {
            // A browser may throttle URL updates. Keep focus and the table usable.
            if (error.name !== 'SecurityError') throw error;
        }
    }
    // the reader changed something: what is hidden now is the browser's own choice, with any it kept that this board lacks
    function save() {
        var here = new Set(items.map(function (it) { return it.key; }));
        (recall('localStorage') || []).forEach(function (k) { if (!here.has(k)) hidden.add(k); });
        store();
    }
    function store() {
        var cleared = remember('sessionStorage', null);
        var saved = remember('localStorage', hidden.size ? Array.from(hidden) : null);
        kept = cleared && saved;
        // A failed clear must override an older selection even after reload.
        explicitClear = !kept && hidden.size === 0;
        apply();
        link();
    }

    menu.addEventListener('change', function (e) {
        if (!e.target.matches('input[data-key]:enabled') || e.target.closest('.form-check.d-none')) return;
        if (e.target.checked) hidden.delete(e.target.dataset.key);
        else hidden.add(e.target.dataset.key);
        save();
    });
    // a clicked button that turns disabled would drop the keyboard's place, so focus goes to its opposite
    showAll.addEventListener('click', function () {
        hidden.clear();
        store();
        (hideAll.disabled ? button : hideAll).focus();
    });
    hideAll.addEventListener('click', function () {
        menu.querySelectorAll('.form-check:not(.d-none) input:not(:disabled)').forEach(function (box) { hidden.add(box.dataset.key); });
        save();
        showAll.focus();
    });
    // a column the board itself leaves out at this width (a phone) is not offered
    function updateChoices() {
        var rows = menu.querySelectorAll('.form-check');
        if (style) style.disabled = true;
        try {
            items.forEach(function (it, n) {
                var shown = it.ths.some(function (th) { return win.getComputedStyle(th).display !== 'none'; });
                rows[n].classList.toggle('d-none', !shown);
            });
        } finally {
            if (style) style.disabled = false;
        }
        menu.querySelectorAll('[role="group"]').forEach(function (g) { g.classList.toggle('d-none', g.querySelector('.form-check:not(.d-none)') === null); });
    }
    root.addEventListener('show.bs.dropdown', function () { expanded = true; draw(); });
    root.addEventListener('hidden.bs.dropdown', function () { expanded = false; });
    win.addEventListener('resize', function () { if (expanded) draw(); });

    function start() { apply(); link(); }
    // a "#" link (the footer's Back to top) adds an unmarked entry with this address, and Back within the page returns to an
    // older address: popstate fires for both
    win.addEventListener('popstate', link);
    // Back can bring the page itself back, as it was left
    win.addEventListener('pageshow', function (e) {
        if (!e.persisted) return;
        hidden = choice();
        start();
    });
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
        // A static board can change its sort without replacing the table.
        if (table()) table().addEventListener('leader-sort', apply);
        var island = selector && table() && table().closest('astro-island');
        if (island) new win.MutationObserver(apply).observe(island, { childList: true, subtree: true, characterData: true });
    }
})
