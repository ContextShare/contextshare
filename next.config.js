/** @type {import('next').NextConfig} */
module.exports = {
  experimental: {
    // These server routes load the bootstrap DDL and pending migrations.
    outputFileTracingIncludes: {
      '/api/v1/setup/*': ['./drizzle/*.sql'],
      '/api/v1/auth/*': ['./drizzle/*.sql'],
      '/auth/login': ['./drizzle/*.sql'],
    },
  },
};
