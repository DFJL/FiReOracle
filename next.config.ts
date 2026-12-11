import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Default 1MB is too small for a statement PDF/image sent as base64
    // from the inbox's paste-or-drop panel.
    serverActions: { bodySizeLimit: "10mb" },
  },
};

export default nextConfig;
