import type { NextConfig } from "next";

const API_PROXY_ORIGIN = process.env.API_PROXY_ORIGIN;

const nextConfig: NextConfig = {
  async rewrites() {
    return API_PROXY_ORIGIN ? [{ source: "/api/:path*", destination: `${API_PROXY_ORIGIN}/api/:path*` }] : [];
  },
};

export default nextConfig;
