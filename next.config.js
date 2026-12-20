/** @type {import('next').NextConfig} */
module.exports = {
  webpack(config) {
    // Embed the checkout's README in the server bundle, including Docker builds.
    config.module.rules.push({ test: /[\\/]README\.md$/, resourceQuery: /^\?raw$/, type: 'asset/source' });
    return config;
  },
};
