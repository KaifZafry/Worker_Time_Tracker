import { Organization } from '../models/Organization.js';

const FALLBACK = { name: 'WSN', timezone: 'America/Vancouver' };

export async function getOrg(): Promise<{ name: string; timezone: string }> {
  const org = await Organization.findOne().lean();
  return org ? { name: org.name, timezone: org.timezone } : FALLBACK;
}

export async function getOrgTimezone(): Promise<string> {
  return (await getOrg()).timezone;
}
