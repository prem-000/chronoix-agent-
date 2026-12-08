import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {(phase: string) => import('next').NextConfig} */
export default function nextConfig(phase) {
  return {
    reactStrictMode: true,
    outputFileTracingRoot: path.resolve(__dirname, '../..'),
    // Separate dev (.next) from production build/start (.next-prod) so running
    // `next build` never corrupts or locks a live `next dev` server.
    distDir:
      process.env.CHRONIX_NEXT_DIST_DIR ||
      (phase === PHASE_DEVELOPMENT_SERVER ? '.next' : '.next-prod'),
  };
}
