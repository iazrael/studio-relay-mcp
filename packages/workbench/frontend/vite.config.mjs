import { defineConfig } from "vite";

// Serve the build from the actual workbench backend. This preserves one origin
// and server-injected workspace, login and preview capability metadata in dev.
export default defineConfig({ build: { target: "es2022" } });
