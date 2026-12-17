// Vite's own types come from "types" in tsconfig.app.json.
interface ImportMetaEnv {
  /** API base URL override, injected by vite.config.ts; see utils/getApiUrl.ts. */
  readonly VITE_API_URL: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
