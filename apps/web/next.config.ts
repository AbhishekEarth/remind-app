import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@remind/shared'],
  outputFileTracingRoot: path.join(__dirname, '../..'),
};

export default nextConfig;
