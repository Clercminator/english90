export const promotionOrigins = {
  landing: 'https://english90-landing.imrtech.xyz',
  platform: 'https://english90.imrtech.xyz',
};

export const campaignKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
export type Campaign = Partial<Record<(typeof campaignKeys)[number], string>>;

export function readCampaign(params: URLSearchParams): Campaign {
  const result: Campaign = {};
  for (const key of campaignKeys) {
    const value = params.get(key)?.trim();
    if (value && /^[a-z0-9_.-]{1,100}$/i.test(value)) result[key] = value.toLowerCase();
  }
  return result;
}

export function withCampaign(url: URL, campaign: Campaign): URL {
  for (const key of campaignKeys) {
    const value = campaign[key];
    if (typeof value === 'string' && /^[a-z0-9_.-]{1,100}$/i.test(value)) url.searchParams.set(key, value.toLowerCase());
  }
  return url;
}
