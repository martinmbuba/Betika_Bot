module.exports = {
  apps: [
    {
      name: 'aviator-server',
      script: 'server.js',
      cwd: __dirname,
      env: {
        NODE_ENV: 'production',
        PORT: 3000
      }
    },
    {
      name: 'aviator-bot',
      script: 'index.js',
      cwd: __dirname,
      env: {
        NODE_ENV: 'production',
        AUTOMATED: 'true',
        PREDICTION_POLL: 'true',
        PREDICTION_SERVER: 'http://localhost:3000',
        PREDICTION_INTERVAL_MS: 3000,
        HEADLESS: 'true'
      }
    }
  ]
};
