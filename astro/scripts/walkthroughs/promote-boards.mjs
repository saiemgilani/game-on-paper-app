// Promotion tour, player and leaderboard pages (feat/promote-ready-flags): player compare ('player-compare'), the
// all-time boards ('all-time-leaderboards'), stat-threshold search ('stat-search'), the conference / Power 4 filters
// ('leaderboard-conference-filter') and the chart builder's registry titles ('metric-registry'). Runs the committed
// flows in one clip; see _promote-tour.mjs.
import { tour } from './_promote-tour.mjs';
import playerCompare from './player-compare.mjs';
import allTime from './all-time-leaderboards.mjs';
import statSearch from './stat-search.mjs';
import conferenceFilter from './leaderboard-conference-filter.mjs';
import chartTitles from './chart-builder-titles.mjs';

export default tour('boards', [
  ['player-compare', playerCompare],
  ['all-time-leaderboards', allTime],
  ['stat-search', statSearch],
  // proof-: stays 'preview' in #540 (proved here, promoted later)
  ['proof-leaderboard-conference-filter', conferenceFilter],
  ['metric-registry', chartTitles],
]);
