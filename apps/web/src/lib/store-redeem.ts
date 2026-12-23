import { supabase } from './supabase';

/** The web app at a store's counter (D-079). The key comes from the link and is kept in memory only. */
export type StoreInfo = { store: string; brand: string };
export type StoreResult = { ok: boolean; reason?: string; message?: string; repeat?: boolean; voucher?: string; code?: string; order?: string; discount?: number | null; discount_type?: string; discount_value?: number; max_discount?: number | null };

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('store-redeem', { body });
  if (!error) return data as T;
  const res = (error as { context?: unknown }).context;
  if (!(res instanceof Response)) throw new Error('No connection. Check the internet and try again.');
  const said = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(res.status === 404 ? 'The store app is not installed on the server yet.' : said?.error ?? 'Something went wrong. Try again.');
}
export const openStore = (key: string) => call<StoreInfo>({ action: 'open', key });
export const redeemInStore = (key: string, f: { code: string; order: string; amount: number | null }) => call<StoreResult>({ action: 'redeem', key, ...f });
/** The key sits after "#", so it is never sent to a server as part of the address. */
export const storeLink = (key: string) => `${window.location.origin}/store#${key}`;
