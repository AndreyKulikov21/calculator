import type { BomSummary } from './types';
import { PRICING_ENDPOINT_URL } from './pricingConfig';

export interface AdminPriceBreakdown {
  items: { label: string; cost: number }[];
  materialsTotal: number;
  laborFixed: number;
  laborPct: number;
  laborTotal: number;
  markupMultiplier: number;
  minOrderPrice: number;
  rawTotal: number;
  totalPriceRub: number;
}

export interface PriceQuoteResponse {
  ok: boolean;
  totalPriceRub?: number;
  currency?: string;
  adminAuthorized?: boolean;
  breakdown?: AdminPriceBreakdown;
  error?: string;
}

const LS_ENDPOINT_KEY = 'signage_calc_pricing_endpoint';
const LS_ADMIN_PIN_KEY = 'signage_calc_admin_pin';

export function getActivePricingEndpoint(): string {
  const custom = localStorage.getItem(LS_ENDPOINT_KEY)?.trim();
  return custom || PRICING_ENDPOINT_URL.trim();
}

export function setCustomPricingEndpoint(url: string): void {
  const trimmed = url.trim();
  if (!trimmed) localStorage.removeItem(LS_ENDPOINT_KEY);
  else localStorage.setItem(LS_ENDPOINT_KEY, trimmed);
}

export function getStoredAdminPin(): string {
  return localStorage.getItem(LS_ADMIN_PIN_KEY) || '';
}

export function setStoredAdminPin(pin: string): void {
  const trimmed = pin.trim();
  if (!trimmed) localStorage.removeItem(LS_ADMIN_PIN_KEY);
  else localStorage.setItem(LS_ADMIN_PIN_KEY, trimmed);
}

export function formatRub(amount: number): string {
  return `${Math.round(amount).toLocaleString('ru-RU')} ₽`;
}

export async function fetchSignPriceQuote(
  bom: BomSummary,
  adminPin = '',
  signal?: AbortSignal
): Promise<PriceQuoteResponse> {
  const endpoint = getActivePricingEndpoint();
  if (!endpoint) {
    return { ok: false, error: 'not_configured' };
  }

  const payload = {
    totalLeds: bom.totalLeds,
    tapeLengthM: Number(bom.tapeLengthM.toFixed(3)),
    acrylicAreaM2: Number(bom.acrylicAreaM2.toFixed(4)),
    pvcAreaM2: Number(bom.pvcAreaM2.toFixed(4)),
    profileDepthMm: bom.profileDepthMm,
    profileLengthM: bom.profileLengthM,
    frameEnabled: bom.frameEnabled,
    frameLengthM: bom.frameLengthM,
    lettersCount: bom.perLetter.length,
    psuList: bom.psuList,
    ...(adminPin ? { adminPin } : {}),
  };

  // text/plain avoids CORS preflight (OPTIONS) which Google Apps Script does not support.
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow',
    signal,
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as PriceQuoteResponse;
}
