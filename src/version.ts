export interface AppVersionInfo {
  version: string;
  releaseChannel: 'Beta' | 'Stable';
  buildDate: string;
}

export const APP_VERSION_INFO: AppVersionInfo = {
  version: 'b07122026',
  releaseChannel: 'Beta',
  buildDate: '07/12/2026',
};
