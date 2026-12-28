module.exports = {
  apps: [
    {
      name: 'afterglow',
      script: 'scripts/start-production.mjs',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
