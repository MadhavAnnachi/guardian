/** Refuse cross-site state-changing requests that declare Sec-Fetch-Site. */
export function allowMutation(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === null) return true;
  return site === "same-origin" || site === "none";
}
