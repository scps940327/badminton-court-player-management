// Public configuration only. The Channel Secret and Google service account remain on the Worker.
import { environment } from './config.mjs?v=100';

const byEnvironment = {
  production: {
    channelId: '2013290875',
    workerUrl: 'https://yongzhi-line-login.badminton-manager.workers.dev',
    retentionEnabled: false,
  },
  staging: {
    // Same LINE channel; add the staging callback URL to it in LINE Developers.
    channelId: '2013290875',
    workerUrl: 'https://yongzhi-line-login-staging.badminton-manager.workers.dev',
    retentionEnabled: false,
  },
  // The emulator has no LINE Worker, so the login button stays hidden locally.
  local: { channelId: '', workerUrl: '', retentionEnabled: false },
};

export const lineConfig = byEnvironment[environment];
