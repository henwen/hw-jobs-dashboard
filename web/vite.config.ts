import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base so the build works at https://henwen.github.io/hw-jobs-dashboard/ and on any custom domain.
export default defineConfig({ base: "./", plugins: [react()] });
