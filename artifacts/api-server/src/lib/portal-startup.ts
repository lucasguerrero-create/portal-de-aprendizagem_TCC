/** Production never bootstraps, rotates credentials, seeds or transitions data. */
export function automaticBootstrapAllowed(env: Record<string, string | undefined>) {
  const maintenanceEnabled = ["1", "true", "on"].includes(
    env.PORTAL_MAINTENANCE_MODE?.trim().toLowerCase() ?? "",
  );
  return env.NODE_ENV === "development" && !maintenanceEnabled;
}
