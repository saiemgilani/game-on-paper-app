// Reuse Header's actual destinations, including their Plus marks, admin URLs and league/season gates.
// Keep the original header as the fallback on clients that cannot open and focus a modal.
(() => {
    const root = document.getElementById('task-navigation');
    if (!root) return;
    const menu = root.closest('#navOptions');
    const directory = root.querySelector('dialog');
    const list = menu?.querySelector(':scope > ul');
    if (!directory || !directory.querySelector('[autofocus]') || !directory.querySelector('#task-title')) return;
    // Cached HTML can outlive its hashed script. Keep the ordinary Header
    // intact until every enhancement control is available.
    const filter = directory.querySelector('[data-directory-filter]');
    const input = filter?.querySelector('input');
    const result = filter?.querySelector('[role=status]');
    const header = menu?.closest('header');
    const strip = root.querySelector('#task-strip');
    if (!header || !strip?.querySelector('[data-open="Directory"]')) return;
    const all = directory.querySelector('[data-open]');
    if (typeof directory.showModal !== 'function' || typeof directory.close !== 'function') return;
    if (!list || !input || !result || !root.dataset.league || !all) return;

    // Set the repeated styling and dialog relationships before revealing the hidden controls.
    for (const control of root.querySelectorAll('#task-strip > *')) {
        control.classList.add('btn', 'btn-link', 'link-body-emphasis', 'text-decoration-none', 'px-2');
        if (control.hasAttribute('data-open')) {
            control.setAttribute('aria-haspopup', 'dialog');
            control.setAttribute('aria-controls', directory.id);
        }
    }
    for (const heading of directory.querySelectorAll('h3')) {
        heading.className = 'text-muted small fw-bold text-uppercase mb-1';
    }

    const groups = [...directory.querySelectorAll('[data-task]')];
    const section = task => groups.find(group => group.dataset.task === task);
    // Validate every destination before moving the first link from the fallback.
    for (const control of strip.querySelectorAll('[data-open]')) {
        if (control.dataset.open !== 'Directory' && !section(control.dataset.open)) return;
    }
    function leaguePath(link) {
        return link.pathname.replace(/^\/(?:nfl|nba|wnba|mbb|wbb)(?=\/|$)/, '') || '/';
    }
    function taskFor(path) {
        if (/^\/year\/\d+\/teams$/.test(path)) return 'Archive';
        if (/^\/(?:scoreboard|games\/find|best-games|watch|daily|predictions|projections|teams\/tonight)?$/.test(path)) return 'Games';
        if (/^\/(?:leaders|leaderboards|coaches|coordinators|head-coaches|rankings|year\/\d+\/(?:coaches|form))\b/.test(path)) return 'Leaders';
        if (/^\/(?:teams|standings|conferences|series|cup|tournaments|playoff|rosters|year\/\d+\/teams)\b/.test(path)) return 'Teams';
        if (/^\/(?:players|all-time\/players|year\/\d+\/players|draft|transfers|recruiting|portal)\b/.test(path)) return 'Players';
        return 'Explore';
    }

    const placements = Array.from(list.querySelectorAll('a[href]:not([href="#"])'), link => {
        const path = leaguePath(link);
        return { link, path, group: section(taskFor(path)) };
    }).filter(({ path }) => path !== '/pro'); // one workspace entry in Professional
    if (groups.some(group => !group.querySelector('h3')) || placements.some(({ group }) => !group)) return;
    for (const { link, path, group } of placements) {
        if (path === '/leaders/teams') link.textContent = link.textContent.replace('All-Time', 'All-Time Teams');
        if (path.startsWith('/all-time/players/')) link.textContent = link.textContent.replace('All-Time', 'All-Time Players');
        if (path.startsWith('/charts/')) link.textContent = 'Charts – ' + link.textContent;
        if (/^\/year\/\d+\/teams$/.test(path)) link.textContent += ' teams';
        link.classList.remove('dropdown-item', 'nav-link', 'px-2', 'link-secondary');
        if (path === '/teams' || path === '/players') group.querySelector('h3').after(link);
        else group.append(link);
    }

    const title = directory.querySelector('#task-title');
    // Work only with the links already granted by the Header. Filtering
    // never sends search text or changes the destination order.
    const normalize = text => text.toLowerCase().replace(/\+\s*\/\s*-/g, ' plus minus ')
        .replace(/\b(q\.b|r\.b|w\.r|t\.e|h\.b|f\.b)\b/g, code => code.replace('.', ''))
        .replace(/[^a-z0-9]+/g, ' ').trim();
    const entries = groups.map(group => ({
        group, links: [...group.querySelectorAll('a')].map(link => ({
            link, text: normalize([group.dataset.task, link.textContent, link.dataset.keywords].join(' ')),
        })),
    }));
    // The compact strip hides four tasks on phones. Jump within the directory
    // without creating a second set of destinations or changing the filter.
    const jumps = filter.querySelector('[data-directory-jumps]');
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn btn-link d-md-none';
    back.textContent = 'Tasks';
    back.setAttribute('aria-label', 'All tasks');
    back.hidden = true;
    title.after(back);
    let previousJump;
    const canReturnToJump = () => !back.hidden && back.getClientRects().length > 0;
    back.addEventListener('click', () => {
        directory.scrollTop = 0;
        previousJump?.focus();
        back.hidden = true;
    });
    for (const button of jumps?.querySelectorAll('[data-jump]') ?? []) {
        const group = section(button.dataset.jump);
        const first = group?.querySelector('a');
        button.hidden = !first;
        if (!first) continue;
        // A shortcut focuses the first link, skipping the heading. Give
        // assistive technology the same task context as the visible title.
        group.id = 'task-group-' + button.dataset.jump;
        const heading = group.querySelector('h3');
        heading.id = group.id + '-title';
        group.setAttribute('aria-labelledby', heading.id);
        button.setAttribute('aria-controls', group.id);
        button.addEventListener('click', () => {
            previousJump = button;
            back.hidden = false;
            first.focus({ preventScroll: true });
            // Account for a wrapped title when the sticky bar grows on a phone.
            directory.scrollTop += group.getBoundingClientRect().top - title.parentElement.getBoundingClientRect().bottom - 8;
        });
    }
    const filterWords = () => normalize(input.value).split(' ').filter(word => word && word !== root.dataset.league.toLowerCase());
    function select(task) {
        back.hidden = true;
        const words = filterWords();
        if (jumps) jumps.hidden = task !== 'Directory' || words.length > 0;
        let count = 0;
        for (const { group, links } of entries) {
            const available = task === 'Directory' || group.dataset.task === task;
            let shown = 0;
            for (const { link, text } of links) {
                // "rb" is a substring of "quarterback". Match position codes as words.
                link.hidden = words.some(word => /^(fb|(?:qb|rb|wr|hb|te)s?)$/.test(word)
                    ? !text.split(' ').includes(word) : !text.includes(word));
                if (!link.hidden) shown++;
            }
            group.hidden = !available || !shown;
            group.querySelector('h3').hidden = task !== 'Directory';
            if (available) count += shown;
        }
        result.textContent = !words.length ? '' : count === 0 ? 'No matches. Try a shorter name.' :
            count + (count === 1 ? ' destination' : ' destinations');
    }
    input.addEventListener('input', () => select('Directory'));
    // Let a keyboard user refine a query without closing the modal. With
    // an empty query, Escape backs out of a phone jump or closes the dialog.
    directory.addEventListener('keydown', event => {
        if (filter.hidden || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (jumps?.contains(event.target) && !jumps.hidden) {
            // Move among available shortcuts without entering a task.
            const buttons = [...jumps.querySelectorAll('[data-jump]:not([hidden])')];
            const current = buttons.indexOf(event.target);
            const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: buttons.length - 1 }[event.key];
            if (current >= 0 && buttons[next]) {
                event.preventDefault();
                buttons[next].focus();
                return;
            }
        }
        const typing = event.target === input;
        if (event.key === 'Escape') {
            if (canReturnToJump() && (!typing || !input.value)) {
                // A league name alone leaves the shortcuts available.
                event.preventDefault();
                back.click();
            } else if (input.value && (typing || event.target.closest('[data-task] a'))) {
                event.preventDefault();
                input.value = '';
                select('Directory');
                directory.scrollTop = 0;
                input.focus();
            }
            return;
        }
        // The mobile Search key should reveal the match without guessing
        // which destination the reader intended or submitting a form.
        const submit = typing && event.key === 'Enter' && filterWords().length > 0;
        // Home and End keep their native caret behavior in the search field.
        const edge = !typing && (event.key === 'Home' || event.key === 'End');
        if (!edge && !submit && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const matches = [...directory.querySelectorAll('[data-task]:not([hidden]) a:not([hidden])')];
        const index = typing ? -1 : matches.indexOf(event.target);
        if (!typing && index < 0) return;
        if (edge) {
            event.preventDefault();
            matches[event.key === 'Home' ? 0 : matches.length - 1].focus();
            return;
        }
        // Return to the originating shortcut before crossing into the
        // preceding task. Desktop and filtered lists still move link by link.
        if (event.key === 'ArrowUp' && canReturnToJump() &&
            event.target === section(previousJump.dataset.jump).querySelector('a')) {
            event.preventDefault();
            back.click();
            return;
        }
        const next = index + (submit || event.key === 'ArrowDown' ? 1 : -1);
        const target = next === -1 ? input : matches[next];
        if (!target) return;
        event.preventDefault();
        if (target === input) directory.scrollTop = 0;
        target.focus();
    });
    let trigger;
    directory.addEventListener('close', () => {
        // Touch activation does not focus a button in every browser. Do
        // not steal focus from a newly opened dialog or page destination.
        // The native close event can precede blur of the dialog's own controls.
        if (directory.open || (document.activeElement !== document.body && !directory.contains(document.activeElement))) return;
        // A change in zoom or orientation may hide the desktop opener.
        const target = trigger?.getClientRects().length ? trigger : strip.querySelector('[data-open="Directory"]');
        target?.focus({ preventScroll: true });
    });
    function open(button) {
        if (!directory.open) trigger = button;
        const task = button.dataset.open;
        const full = task === 'Directory';
        directory.removeAttribute('data-anchored');
        directory.toggleAttribute('data-all', full);
        all.hidden = full;
        title.textContent = root.dataset.league + ' – ' + task;
        input.value = '';
        filter.hidden = !full;
        select(task);
        if (!directory.open) directory.showModal();
        // Anchor a short desktop list to its trigger; the directory and phone sheets stay centered.
        const { bottom, left } = button.getBoundingClientRect();
        if (!full && window.innerWidth >= 768 && bottom + directory.offsetHeight < window.innerHeight) {
            directory.style.setProperty('--task-y', bottom + 'px');
            directory.style.setProperty('--task-x', Math.min(left, innerWidth - directory.offsetWidth - 8) + 'px');
            directory.toggleAttribute('data-anchored', true);
        }
        directory.scrollTop = 0;
        directory.querySelector('[autofocus]').focus();
    }
    for (const button of root.querySelectorAll('[data-open]')) {
        button.addEventListener('click', () => open(button));
    }
    // A wider viewport hides both phone controls. Some browsers already
    // returned focus to the body by the time the resize event arrives.
    let responsiveControl;
    document.addEventListener('focusin', event => {
        const el = event.target;
        const stripControl = strip.contains(el) && el.matches('.task-wide, .task-phone');
        responsiveControl = el === back || jumps?.contains(el) || stripControl ? el : null;
    });
    // The directory changes from a grid to a single column. The same
    // link retains focus, but can move outside the dialog's scrollport.
    function revealFocusedControl() {
        const link = document.activeElement;
        if (!directory.open || !directory.contains(link) || !link.matches('#task-sections a, [data-directory-filter] input, [data-jump]')) return;
        const rect = link.getBoundingClientRect();
        // A phone keyboard can shrink or pan the visual viewport alone.
        const viewport = window.visualViewport;
        const start = viewport?.offsetTop ?? 0;
        const end = start + (viewport?.height ?? window.innerHeight);
        const top = Math.max(title.parentElement.getBoundingClientRect().bottom, start) + 8;
        const bottom = Math.min(directory.getBoundingClientRect().bottom, end) - 8;
        if (bottom <= top) return;
        if (rect.top < top) directory.scrollTop += rect.top - top;
        else if (rect.bottom > bottom) directory.scrollTop += rect.bottom - bottom;
    }
    // Native focus scrolling cannot predict the height of a wrapped
    // sticky heading when a reader tabs or arrows back through the list.
    directory.addEventListener('focusin', revealFocusedControl);
    window.visualViewport?.addEventListener('resize', revealFocusedControl);
    window.visualViewport?.addEventListener('scroll', revealFocusedControl);
    window.addEventListener('resize', () => {
        directory.removeAttribute('data-anchored');
        revealFocusedControl();
        if (!responsiveControl || responsiveControl.getClientRects().length) return;
        if (document.activeElement !== responsiveControl && document.activeElement !== document.body) return;
        if (!directory.open && strip.contains(responsiveControl)) {
            strip.querySelector('[data-open="Directory"]').focus({ preventScroll: true });
        } else if (directory.open && !filter.hidden && directory.contains(responsiveControl)) {
            directory.scrollTop = 0;
            input.focus();
        }
    });
    directory.addEventListener('click', event => {
        // A comparison opened in a second tab should leave the current
        // directory, filter and keyboard position available for another pick.
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (event.target.closest('a')) directory.close();
        if (event.target === directory) {
            const rect = directory.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) directory.close();
        }
    });

    const search = root.querySelector('[data-search]');
    if (search) search.addEventListener('click', event => {
        event.stopPropagation(); // SiteSearch treats an outside click as dismissal.
        const input = menu.querySelector('#site-search-input');
        if (!input) return;
        if (input.getClientRects().length) input.focus();
        else menu.querySelector('[aria-controls="site-search-form"]')?.click();
    });

    const reserve = () => document.documentElement.style.setProperty('--task-space', strip.offsetHeight + 'px');
    header.classList.add('task-ready');
    root.hidden = false;
    reserve();
    if (window.ResizeObserver) new ResizeObserver(reserve).observe(strip);

    // Footer arrives after this blocking Header script. Use the existing
    // preview marker as a flex item on phones, never an overlay on the page.
    function placeBadge() {
        const badge = document.querySelector('#task-preview-badge:not([data-admin-preview])');
        if (!badge || !window.matchMedia) return;
        const phone = window.matchMedia('(max-width: 767.98px)');
        const anchor = document.createComment('preview badge');
        badge.before(anchor);
        const sync = () => {
            badge.classList.toggle('my-1', phone.matches);
            if (phone.matches) strip.append(badge);
            else anchor.after(badge);
            reserve();
        };
        phone.addEventListener('change', sync);
        sync();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', placeBadge, { once: true });
    else placeBadge();
})();
