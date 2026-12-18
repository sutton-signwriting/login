export const stagingHost = "login-test.signwriting.org";
export const stagingOrigin = "https://" + stagingHost;

// Extend explicitly when another test partner is provisioned.
export function stagingPartnerOrigin(site: string) {
  if (site === "test.signpuddle.org") return "https://test.signpuddle.org";
  if (site === "smoke.example.test") return stagingOrigin;
}
