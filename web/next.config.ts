import type { NextConfig } from "next";

// Transport /api/v1 ditangani route handler same-origin
// (app/api/v1/[...path]/route.ts) yang membaca API_INTERNAL_URL saat runtime,
// sehingga build tidak bergantung pada backend atau env API_INTERNAL_URL.
const nextConfig: NextConfig = {};

export default nextConfig;
