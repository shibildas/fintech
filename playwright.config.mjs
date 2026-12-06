export default {
  testDir: "./e2e",
  timeout: 30_000,
  retries: 1,
  use: {
    baseURL: "http://127.0.0.1:7860",
    headless: true,
  },
  webServer: {
    command: "PORT=7860 CLOUD_SINGLE_PORT=true node scripts/cloud-server.ts",
    url: "http://127.0.0.1:7860/health",
    reuseExistingServer: !process.env.CI,
    timeout: 20_000,
  },
};
