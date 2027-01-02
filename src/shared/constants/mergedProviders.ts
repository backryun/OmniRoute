/**
 * Ids and prefixes of providers that were merged into another one, with the id that serves them
 * now. Saved combos, clients and key rules may still use the old name.
 */
export const MERGED_PROVIDER_IDS: Readonly<Record<string, string>> = {
  // Alibaba sells one Token Plan through the Model Studio and the Qwen Cloud console.
  "bailian-coding-plan": "qwen-cloud-token-plan",
  bcp: "qwen-cloud-token-plan",
};

/** The id that serves `provider` now, followed by every old name of it. */
export function mergedProviderNames(provider: string): string[] {
  const id = Object.hasOwn(MERGED_PROVIDER_IDS, provider)
    ? MERGED_PROVIDER_IDS[provider]
    : provider;
  return [
    id,
    ...Object.keys(MERGED_PROVIDER_IDS).filter((name) => MERGED_PROVIDER_IDS[name] === id),
  ];
}

/** `old/<model>` under the id that serves it now. Every other string is returned unchanged. */
export function renameMergedProviderPrefix(model: string): string {
  const slash = model.indexOf("/");
  const prefix = slash > 0 ? model.slice(0, slash) : "";
  return Object.hasOwn(MERGED_PROVIDER_IDS, prefix)
    ? `${MERGED_PROVIDER_IDS[prefix]}${model.slice(slash)}`
    : model;
}
