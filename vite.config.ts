import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type ViteDevServer } from 'vite';
import type { Server as HttpServer } from 'node:http';

function attachGameSocketPlugin() {
	return {
		name: 'attach-game-socket',
		configureServer(server: ViteDevServer) {
			server.httpServer?.once('listening', () => {
				const http = server.httpServer as HttpServer | null;
				if (!http) return;
				const addr = http.address();
				const port =
					typeof addr === 'object' && addr && 'port' in addr
						? addr.port
						: server.config.server.port;
				const rawHost =
					server.config.server.host === true
						? '127.0.0.1'
						: typeof server.config.server.host === 'string'
							? server.config.server.host
							: '127.0.0.1';
				const host = rawHost === '0.0.0.0' ? '127.0.0.1' : rawHost;
				const baseUrl = `http://${host}:${port}`;
				void import('./src/lib/server/gameSocket.js').then(({ attachGameSocket }) => {
					attachGameSocket(http, baseUrl);
				});
			});
		}
	};
}

export default defineConfig({
	plugins: [tailwindcss(), sveltekit(), attachGameSocketPlugin()],
	server: {
		host: '0.0.0.0',
		port: 5175,
		// Explore (and ticks) write SQLite under prisma/; watching those files triggers Vite
		// full-reload (~20ms debounced) and looks like a refresh on every tile click.
		watch: {
			ignored: [
				'**/prisma/**/*.db',
				'**/prisma/**/*.db-journal',
				'**/prisma/**/*.db-wal',
				'**/prisma/**/*.db-shm'
			]
		}
	}
});
