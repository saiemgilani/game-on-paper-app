import { qaGamesTable, qaRulesTable, qaSeasonTable, qaSummary, type QaTable, type QaSeason } from '../../utils/adminQa';
import { api } from '../api';
import { control, element, table } from '../view';

// ---- QA: the validation verdict every /process response carries ----
// Only the rule histogram is window-scoped, so the window lives in that
// section. The season comes from the Sportsdataverse API via /admin/api/qa-season
// and does not move, so it is fetched once per page.
let qaDays = 7;
let qaSeason: Promise<QaSeason | null> | undefined;
export async function refreshQa() {
  const [live, season] = await Promise.all([
    api('qa', `?days=${qaDays}`).catch(() => null),
    (qaSeason ??= api('qa-season').catch(() => { qaSeason = undefined; return null; })),
  ]);
  const d = live ?? { games: [], rules: [], totals: {}, days: qaDays };
  const s = season ?? { rows: [], season: 0, ok: false };
  const put = (id: string, noteId: string, t: QaTable) => {
    table(id, t.head, t.rows);
    element(noteId).textContent = t.note;
  };
  put('t-qagames', 'qa-games-note', qaGamesTable(d, live !== null));
  put('t-qarules', 'qa-rules-note', qaRulesTable(d, live !== null));
  put('t-qaseason', 'qa-season-note', qaSeasonTable(s));
  element('qa-summary').textContent = qaSummary(d, live !== null);
  element('qa-season-year').textContent = s.season ? `(season ${s.season})` : '';
}
export function wireQa() {
  const picker = control('qa-window', HTMLSelectElement);
  picker.addEventListener('change', () => {
    qaDays = Number(picker.value);
    refreshQa().catch((err) => console.error(err));
  });
}
