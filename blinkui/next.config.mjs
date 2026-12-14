/** @type {import('next').NextConfig} */
const nextConfig = {
  // ESLint runs during builds; lint errors fail the build instead of
  // being silently ignored.
  eslint: {
    ignoreDuringBuilds: false,
  },
  poweredByHeader: false,
  experimental: {
    // pg is a server-only native-ish dependency; keep it out of the bundle.
    serverComponentsExternalPackages: ['pg'],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=(self)',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
