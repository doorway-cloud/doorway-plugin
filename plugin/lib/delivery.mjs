// A target must advertise the supported protocol before any connection or upload.
// Never infer support from an app name, version string, cached destination or platform.
import { VM_DATA_DIR, VM_SOURCE_DIR } from './constants.mjs';

const unsupported = 'This plugin cannot deploy to this app. Check its dashboard or contact support. Your app is unchanged.';
export function deliveryIssue(app) { return app.deployment_protocol === 1 ? null : unsupported; }
export function useJobs() { return true; }
export function deliveryApi() { return {}; }
export function deliveryView(app) {
  if (deliveryIssue(app)) throw new Error(unsupported);
  return { vm: { source: VM_SOURCE_DIR, data: VM_DATA_DIR }, deploy_with: 'tools' };
}
export function localCommand() { throw new Error(unsupported); }
export function directSteps() { return { prepare: localCommand, forget() {} }; }
