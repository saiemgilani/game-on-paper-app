interface ImportMetaEnv {
  readonly PYTHON_HTTP_URL: string;
  readonly PYTHON_HTTP_TOKEN: string;
  readonly SDV_AUTH_TOKEN: string;
  readonly APP_VERSION: string;
  readonly PROCESSOR_VERSION?: string;
  readonly PROCESSOR_VERSION_FOOTBALL?: string;
  readonly PROCESSOR_VERSION_BASKETBALL?: string;
  readonly SEASON_MODE: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare namespace App {
    interface Locals {
        preview?: boolean;
        adminAuthed?: boolean;
        /** a signed-in admin sees Plus boards and sections whole, like a Plus viewer, unless ?admin_view=live (middleware.ts) */
        adminPlus?: boolean;
        /** admin-only per-request flag overrides (?flags=; utils/adminView.ts) */
        flagOverrides?: Record<string, boolean>;
        /** vetted audit identity (set on /admin paths): a named account's username, "svc:<ADMIN_USER>" for basic auth, or "admin-cookie" for a shared-login session */
        adminActor?: string;
        /** who the admin is: a named account (any path) or the service account (/admin paths); unset for a shared-login session */
        adminUser?: import('./utils/adminSession').AdminUser;
        /** a UI account (utils/adminAccounts.ts) signed in but still to choose its own password: reaches only /admin/password, its API and sign-out; never adminAuthed */
        adminPending?: import('./utils/adminSession').AdminUser;
        /** the preview switcher (utils/viewAs.ts), for a verified preview viewer outside /admin: whose view this render is */
        viewAs?: import('./utils/viewAs').ViewAs;
        /** which league this request renders; set by the page (pages/nfl/** set 'nfl'), 'cfb' when absent */
        league?: import('./utils/league').League;
        /** 'final-score-first' chip label for this game, set by routes/game.ts; null = no chip */
        firstFinal?: string | null;
        /** 'football-best-games' (ACC-2026-0363): this final's sdv-db game_excitement row, read by routes/game.ts before
         *  the cache policy; null = none (no row yet, or the read failed: the route shortens the page's hold) */
        gameExcitement?: import('./resources/bestGames').GameExcitementRow | null;
        /** the Pro entitlement, resolved by the middleware on /pro paths, and on a basketball or NFL game page with a Pro
         *  panel live (utils/pro.ts hasProPanels), only when it opens the odds board; null = none or expired */
        pro?: import('./utils/pro').ProViewer | null;
        /** 'gop-plus': the viewer's live entitlement of any tier (Pro includes Plus), resolved by the middleware on /plus paths; null = none */
        plus?: import('./utils/plus').PlusViewer | null;
        /** 'plus-teasers': a Plus-gated board rendering its teaser for a reader without Plus (middleware's Plus gate) */
        plusTeaser?: boolean;
    }
  interface SessionData {
    favorites?: {
      teams?: (string | number)[];
      games?: (string | number)[];
    }
  }
}