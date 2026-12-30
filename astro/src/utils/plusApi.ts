/**
 * What every /plus/api route answers with and checks before it reads a body ('gop-plus'). The middleware has already
 * answered 401 to a reader without an entitlement and keeps these paths no-store; `locals.plus` is the second lock.
 */
import { readCapped } from './feedback';

const NO_STORE = { 'Cache-Control': 'no-store' };

export const plusOk = (body: Record<string, unknown>) => Response.json({ ok: true, ...body }, { headers: NO_STORE });
export const plusRefused = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: NO_STORE });
export const plusRequired = () => plusRefused(401, 'plus required');

/**
 * The JSON body of a write from this site's own pages, or the refusal to answer with: 403 from another origin, 415 for
 * anything but JSON, 413 past `max` bytes (a declared length is refused unread, and a chunked body stops being read at
 * the cap), 400 for text that is not JSON. The gop_pro cookie is SameSite=Lax, so the origin check is a second lock.
 */
export async function readPlusWrite(request: Request, max: number): Promise<{ body: unknown } | { refused: Response }> {
    if (request.headers.get('origin') !== new URL(request.url).origin) return { refused: plusRefused(403, 'cross-site request') };
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return { refused: plusRefused(415, 'send JSON') };
    if (Number(request.headers.get('content-length') ?? 0) > max) return { refused: plusRefused(413, 'too large') };
    if (request.signal.aborted) return { refused: plusRefused(400, 'incomplete request') };
    const bytes = request.body ? await readCapped(request.body, max, request.signal).catch(() => undefined) : new Uint8Array();
    if (bytes === undefined || request.signal.aborted) return { refused: plusRefused(400, 'incomplete request') };
    if (bytes === null) return { refused: plusRefused(413, 'too large') };
    try { return { body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }; } catch { return { refused: plusRefused(400, 'not JSON') }; }
}
