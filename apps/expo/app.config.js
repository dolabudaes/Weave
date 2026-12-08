const { isIP } = require("node:net");

module.exports = ({ config }) => {
  if (process.env.WEAVE_RELEASE !== "1") return config;

  const endpoint = process.env.EXPO_PUBLIC_API_URL?.trim();
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Set EXPO_PUBLIC_API_URL to the production HTTPS API before building.");
  }
  if (
    url.protocol !== "https:" || !url.hostname.includes(".") || isIP(url.hostname) ||
    /\.(?:localhost|local|test|invalid|example)$/i.test(url.hostname) ||
    url.username || url.password || url.search || url.hash || url.pathname !== "/"
  ) {
    throw new Error("EXPO_PUBLIC_API_URL must be a public HTTPS origin.");
  }

  return {
    ...config,
    ios: {
      ...config.ios,
      infoPlist: {
        ...config.ios.infoPlist,
        NSAppTransportSecurity: { NSAllowsArbitraryLoads: false },
      },
    },
  };
};
