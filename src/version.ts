export interface AppVersionInfo {
  version: string;
  releaseChannel: 'Beta' | 'Stable';
  buildDate: string;
}

export const APP_VERSION_INFO: AppVersionInfo = {
  version: 'b05122026',
  releaseChannel: 'Beta',
  buildDate: '05/12/2026',
};
