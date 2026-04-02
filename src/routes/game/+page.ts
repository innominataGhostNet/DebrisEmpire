/** Game UI depends on `localStorage` / `sessionStorage` for snapshots; SSR would render “Starting colony” while the client hydrates with real map state and Svelte would discard the server HTML — full remount + dev re-fetch of all modules. */
export const ssr = false;
