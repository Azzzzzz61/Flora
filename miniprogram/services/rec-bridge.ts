import type { BouquetListQuery, BouquetSummary, Page } from '../types/bouquet';
import * as st from '../utils/storage';

export const REC_PROFILE_KEY = 'flora_rec_profile_v1';
export const REC_IMPRESSIONS_KEY = 'flora_rec_impressions_v1';
export const REC_ENABLED_KEY = 'flora_rec_enabled_v1';
export type RecSignalType = 'recipe_save'|'share'|'favorite'|'unfavorite'|'detail_deep'|'search_intent'|'scene_intent'|'detail_click'|'detail_dwell'|'bounce';
export type RecSignalEvent = Readonly<{ type: RecSignalType; bouquetId?: string; colorFamily?: string; form?: string; speciesIds?: readonly string[]; wrappingStyle?: string; petSafe?: boolean; materialType?: string; dwellMs?: number; ts?: number }>;
export type RecBouquetPageOptions = Readonly<{ sessionId?: number; preferFastFirstPage?: boolean; pinnedPrefixIds?: readonly string[]; personalized?: boolean; now?: Date }>;
export interface RecEngineApi {
  page(q: BouquetListQuery, c: string | null, l: number, o: RecBouquetPageOptions): Promise<Page<BouquetSummary>>;
  prefetch(): Promise<void>;
  flush(s: readonly RecSignalEvent[], i?: readonly string[]): void;
  reset(): void;
  clear(rm?: boolean): void;
}
type EP = Promise<RecEngineApi | null>;
let eng: RecEngineApi | null = null, job: EP | null = null, sid = 1;
const qS: RecSignalEvent[] = [], qI: string[] = [];

export const isPersonalizationEnabled = () => st.readStorage<boolean | ''>(REC_ENABLED_KEY, '') !== false;
export const setPersonalizationEnabled = (v: boolean) => { v ? st.removeStorage(REC_ENABLED_KEY) : st.writeStorage(REC_ENABLED_KEY, false); eng?.reset(); };
export const getRecSessionId = () => sid;
export const nextRecSessionId = () => (eng?.reset(), ++sid);
export const resetRecSessionCache = () => { eng?.reset(); };
export const clearRecMemoryState = () => { qS.length = qI.length = 0; eng?.clear(false); };
export const recordRecSignal = (s: RecSignalEvent) => {
  if (!isPersonalizationEnabled()) return;
  const e = s.ts ? s : { ...s, ts: Date.now() };
  eng ? eng.flush([e]) : qS.push(e) > 64 && qS.shift();
};
export const recordRecImpressions = (ids: readonly string[]) => {
  if (!isPersonalizationEnabled() || !ids.length) return;
  if (eng) return eng.flush([], ids);
  qI.push(...ids.filter(Boolean));
  if (qI.length > 160) qI.splice(0, qI.length - 160);
};
export const loadRecEngine = (): EP => eng ? Promise.resolve(eng) : job || (
  typeof require < 'u' && require.async
    ? (job = require.async('../pkg-tiaohua/services/rec-engine.js').then((m) => {
        const a = (m?.default || m) as RecEngineApi | undefined;
        if (!a?.page) return null;
        if (qS.length || qI.length) a.flush(qS.splice(0), qI.splice(0));
        return (eng = a);
      }).catch(() => null).finally(() => { job = null; }))
    : Promise.resolve(null)
);
