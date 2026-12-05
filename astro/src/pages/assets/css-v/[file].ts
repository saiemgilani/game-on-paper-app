import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { staleAssetResponse } from '../../../utils/assetUrl';

// Reached only when no static asset matches: a page cached before a deploy links an old hash.
export const GET: APIRoute = ({ url }) => staleAssetResponse(url, (u) => env.ASSETS.fetch(u) as unknown as Promise<Response>);
