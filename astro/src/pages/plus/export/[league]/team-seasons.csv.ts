import type { APIRoute } from 'astro';
import { seasonFinderExport } from '../../../../features/seasonFinder/csv';

export const prerender = false;

// /plus/export/<cfb|nfl>/team-seasons.csv: the Team Season Finder's download (features/seasonFinder/csv.ts)
export const GET: APIRoute = (context) => seasonFinderExport(context, 'team');
