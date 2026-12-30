// A route's file-name stem (screenshots, clips, saved HTML, reports). A query string
// (`/players/1?season=2025`) is kept, after a `_`, so it never collides with the bare
// path; a query-free route keeps the stem it always had, so older evidence links hold.
export const slug = (r) => {
  const q = r.indexOf('?');
  const path = q < 0 ? r : r.slice(0, q);
  const stem = path === '/' ? 'home' : path.replace(/^\/+|\/+$/g, '').replace(/[^\w-]+/g, '-');
  return q < 0 ? stem : `${stem}_${r.slice(q + 1).replace(/[^\w-]+/g, '_')}`;
};
