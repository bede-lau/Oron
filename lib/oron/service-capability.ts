export type ServiceRuntimeMode = {
  siteOwnerPrivate?: string;
  serviceTicksEnabled?: string;
};

/** Scheduled service requests are valid only on the private Site with its explicit service flag. */
export function serviceAccessEnabled(mode: ServiceRuntimeMode): boolean {
  return mode.siteOwnerPrivate === 'true' && mode.serviceTicksEnabled === 'true';
}
