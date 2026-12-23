import type { APIRoute } from 'astro';
import { seasonFinderExport } from '../../../../features/seasonFinder/csv';

export const prerender = false;

// /plus/export/<cfb|nfl>/player-seasons.csv: the Season Finder's download (features/seasonFinder/csv.ts)
export const GET: APIRoute = (context) => seasonFinderExport(context, 'player');
