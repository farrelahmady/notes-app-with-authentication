import type { NextConfig } from "next";

// Preview lokal: browser memakai path relatif /api/v1 lalu Next mem-proxy ke service api.
const apiInternal = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8080";

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${apiInternal}/api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
