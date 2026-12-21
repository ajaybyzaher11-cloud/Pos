/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare const __APP_BUILD_ID__: string;
declare const __APP_VERSION__: string;

interface Window {
  __SERVER_SYSTEM_SETTINGS__?: {
    system_name?: string;
    system_logo_url?: string | null;
    system_logo_badge_url?: string | null;
    group_avatar_url?: string | null;
    team_avatar_url?: string | null;
    theme_primary_color?: string;
    theme_accent_color?: string;
    theme_bg_color?: string;
    invoice_primary_color?: string;
    invoice_accent_color?: string;
  };
}
