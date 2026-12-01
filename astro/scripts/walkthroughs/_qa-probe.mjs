// In-page QA probe for the promotion tours (_promote-tour.mjs runs it after each stop). It measures what a
// screenshot hides, on the page as the stop left it:
//   overflow  -- the page scrolls sideways, or an element pokes past the viewport outside a scroll box
//   clipped   -- text cut off by its box (ellipsis or overflow:hidden with more content than width)
//   targets   -- controls smaller than 24x24 CSS px (WCAG 2.2 2.5.8), inline links in running text exempt
//   unnamed   -- links, buttons and form controls with no accessible name; images without alt
//   tinyText  -- text set under 11px
//   dupIds    -- ids used more than once
// Each list keeps a few samples (a short selector + text) so a finding can be found again.
// Plain function source: page.evaluate serialises it, so it must not close over module scope.
export function qaProbe() {
  const W = document.documentElement.clientWidth;
  const sel = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${id}${cls}`.slice(0, 80);
  };
  const text = (el) => (el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const inScrollBox = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true;
    }
    return false;
  };
  const sample = (arr, n = 6) => arr.slice(0, n);
  const all = [...document.body.querySelectorAll('*')];

  const leaking = [];
  for (const el of all) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > W + 1 && r.left < W && !inScrollBox(el)) leaking.push(`${sel(el)} right=${Math.round(r.right)}`);
  }
  const clipped = [];
  for (const el of all) {
    if (el.children.length > 2 || !visible(el) || el.closest('.visually-hidden, .sr-only')) continue;
    const cs = getComputedStyle(el);
    const clips = cs.textOverflow === 'ellipsis' || (cs.overflowX === 'hidden' && cs.whiteSpace === 'nowrap');
    if (clips && el.scrollWidth > el.clientWidth + 1 && text(el)) clipped.push(`${sel(el)} "${text(el)}"`);
  }
  const targets = [];
  for (const el of document.querySelectorAll('a[href], button, select, input:not([type=hidden]), [role=button], summary')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    // inline links inside running text are exempt from 2.5.8
    if (el.tagName === 'A' && cs.display === 'inline' && el.closest('p, li, td, th, dd, figcaption, small')) continue;
    // an inline link inside a sentence of its parent's own text is running text too
    if (el.tagName === 'A' && cs.display === 'inline' && [...el.parentElement.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 2)) continue;
    // Bootstrap's .btn-check input is visually hidden; its <label class="btn"> is the target
    if (el.matches('input.btn-check')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) targets.push(`${sel(el)} ${Math.round(r.width)}x${Math.round(r.height)} "${text(el)}"`);
  }
  const idsText = (el) => (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim();
  const unnamed = [];
  for (const el of document.querySelectorAll('a[href], button, [role=button]')) {
    if (!visible(el)) continue;
    const name = (el.innerText || '').trim() || el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector('img[alt]:not([alt=""])');
    // aria-labelledby names it only when the ids it lists exist and carry text (a broken reference is unnamed)
    const byIds = idsText(el);
    if (!name && !byIds) unnamed.push(`${sel(el)} ${(el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  for (const el of document.querySelectorAll('select, input:not([type=hidden]), textarea')) {
    if (!visible(el)) continue;
    const labelled = [...(el.labels ?? [])].some((l) => l.textContent.trim()) || el.getAttribute('aria-label') || idsText(el) || el.getAttribute('title');
    if (!labelled) unnamed.push(`${sel(el)} (form control)`);
  }
  for (const img of document.querySelectorAll('img')) if (visible(img) && !img.hasAttribute('alt')) unnamed.push(`${sel(img)} (img, no alt) ${img.getAttribute('src')?.slice(-40) ?? ''}`);
  const tiny = [];
  for (const el of all) {
    if (!visible(el) || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 11) tiny.push(`${sel(el)} ${fs}px "${text(el)}"`);
  }
  const kinds = {};
  for (const u of unnamed) { const k = u.includes('(img') ? 'img' : u.includes('(form control)') ? 'form' : u.split(/[.#\s]/)[0]; kinds[k] = (kinds[k] ?? 0) + 1; }
  const ids = {};
  for (const el of document.querySelectorAll('[id]')) ids[el.id] = (ids[el.id] ?? 0) + 1;
  const dupIds = Object.entries(ids).filter(([, n]) => n > 1).map(([id, n]) => `${id} x${n}`);
  return {
    width: W,
    pageScrollX: Math.max(0, document.documentElement.scrollWidth - W),
    overflow: leaking.length, overflowSamples: sample(leaking),
    clipped: clipped.length, clippedSamples: sample(clipped),
    smallTargets: targets.length, smallTargetSamples: sample(targets),
    unnamed: unnamed.length, unnamedKinds: kinds, unnamedSamples: sample(unnamed),
    tinyText: tiny.length, tinyTextSamples: sample(tiny),
    dupIds: dupIds.length, dupIdSamples: sample(dupIds),
  };
}
