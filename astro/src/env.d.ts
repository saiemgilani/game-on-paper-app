interface ImportMetaEnv {
  readonly PYTHON_HTTP_URL: string;
  readonly PYTHON_HTTP_TOKEN: string;
  readonly SDV_AUTH_TOKEN: string;
  readonly APP_VERSION: string;
  readonly PROCESSOR_VERSION?: string;
  readonly SEASON_MODE: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare namespace App {
    interface Locals {
        preview?: boolean;
        adminAuthed?: boolean;
        /** admin-only per-request flag overrides (?flags=; utils/adminView.ts) */
        flagOverrides?: Record<string, boolean>;
        /** vetted audit identity: basic-auth username or "admin-cookie" */
        adminActor?: string;
        /** which league this request renders; set by the page (pages/nfl/** set 'nfl'), 'cfb' when absent */
        league?: import('./utils/league').League;
        /** 'final-score-first' chip label for this game, set by routes/game.ts; null = no chip */
        firstFinal?: string | null;
        /** the Pro entitlement, resolved by the middleware on /pro paths; null = none or expired */
        pro?: import('./utils/pro').ProViewer | null;
        /** 'gop-plus': the viewer's live entitlement of any tier (Pro includes Plus), resolved by the middleware on /plus paths; null = none */
        plus?: import('./utils/plus').PlusViewer | null;
    }
  interface SessionData {
    favorites?: {
      teams?: (string | number)[];
      games?: (string | number)[];
    }
  }
}