export interface AppVersionInfo {
  version: string;
  releaseChannel: 'Beta' | 'Stable';
  buildDate: string;
}

export const APP_VERSION_INFO: AppVersionInfo = {
  version: 'b08122026-3',
  releaseChannel: 'Beta',
  buildDate: '08/12/2026',
};
