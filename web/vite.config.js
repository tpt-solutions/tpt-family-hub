import { defineConfig } from 'vite';

// Relative base so the same build works from the LAN (tpt-cortex) and from a public static host.
// JSX is compiled by Vite's built-in esbuild, so no framework plugin is needed.
export default defineConfig({
  base: './',
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    sourcemap: true,
  },
});
