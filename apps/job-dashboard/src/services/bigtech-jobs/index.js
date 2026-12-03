import { collectAmazon } from './amazon.js';
import { collectDaangn } from './daangn.js';
import { collectGreeting } from './greeting.js';
import { collectCoupang, collectKrafton } from './greenhouse.js';
import { collectJobKoreaDiscovery } from './jobkorea.js';
import { collectJumpit } from './jumpit.js';
import { collectKakao } from './kakao.js';
import { collectLine } from './line.js';
import { collectNaver } from './naver.js';
import { collectToss } from './toss.js';
import { collectWoowahan } from './woowahan.js';

/**
 * Anonymous, fetch-only adapters. The caller owns persistence and notifications.
 * Each collector accepts (fetcher, { today, budget }) and returns
 * { listed, candidates, failed, postings: PublicPosting[] }.
 * @typedef {(fetcher: import('../public-jobs/text.js').Fetcher,
 * options: { today: string; budget: number }) => Promise<{
 * listed: number; candidates: number; failed: number;
 * postings: import('../public-jobs/repository.js').PublicPosting[]
 * }>} BigtechCollector
 */
/** @type {Record<'amazon' | 'line' | 'naver' | 'daangn' | 'kakao' | 'toss' | 'coupang' | 'krafton' | 'woowahan' | 'greeting' | 'jumpit' | 'jobkorea', BigtechCollector>} */
export const BIGTECH_COLLECTORS = {
  amazon: collectAmazon,
  line: collectLine,
  naver: collectNaver,
  daangn: collectDaangn,
  kakao: collectKakao,
  toss: collectToss,
  coupang: collectCoupang,
  krafton: collectKrafton,
  woowahan: collectWoowahan,
  greeting: collectGreeting,
  jumpit: collectJumpit,
  jobkorea: collectJobKoreaDiscovery,
};
