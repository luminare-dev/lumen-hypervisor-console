import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The web app lives in web/; the build goes to web/dist, which the server serves.
// `npm run dev` proxies /api (and the console sockets) to a console server on port 8080.
export default defineConfig({
    root: 'web',
    plugins: [react()],
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        // noVNC uses top-level await.
        target: 'es2022',
        sourcemap: false,
        assetsInlineLimit: 0,
        chunkSizeWarningLimit: 900,
    },
    server: {
        proxy: { '/api': { target: 'http://127.0.0.1:8080', ws: true } },
    },
});
