import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const serverPort = Number(process.env.AGENT_SERVER_PORT ?? 4189);

export default defineConfig({
    plugins: [react()],
    server: {
        port: 5179,
        proxy: {
            '/api': `http://localhost:${serverPort}`,
        },
    },
});
