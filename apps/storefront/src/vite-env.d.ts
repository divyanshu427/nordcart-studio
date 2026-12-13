/// <reference types="vite/client" />

/** Environment variables the storefront reads (all VITE_ variables are public: they end up in the browser bundle). */
interface ImportMetaEnv {
  /** Base URL of the API, e.g. http://localhost:4001 (no trailing slash). */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
