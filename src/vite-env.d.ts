/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_HOMEPAGE?: string;
  readonly VITE_DEFAULT_HOMESERVER?: string;
  readonly VITE_PUSH_GATEWAY_URL?: string;
  readonly VITE_PUSH_APP_ID?: string;
  readonly VITE_MAP_STYLE?: string;
  readonly VITE_MAP_STYLE_DARK?: string;
}
declare const __APP_VERSION__: string;
declare const __BUILT_AT__: number;
