import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  collectCleaneye,
  listCleaneye,
  parseCleaneyeBody,
  toCleaneyePosting,
} from '../cleaneye.js';

const item = (entSeq, sidoCd, entTitle) => ({
  empyear: '2026',
  ypEntId: 'B000771',
  entSeq,
  sidoCd,
  entName: '수원컨벤션센터',
  entTitle,
  pubDate: '2026-10-14',
  pubEndDate: '2026-10-20',
});

const page = (body) => `<html><nav>기관정보 메뉴</nav><main>${body}</main>
<section>기관정보 기관명 수원컨벤션센터 주소 경기</section></html>`;

describe('클린아이 adapter', () => {
  it('pages through the JSON list until the count is covered', async () => {
    const seen = [];
    const fetcher = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body));
      seen.push(`${form.get('status')}:${form.get('pageIndex')}`);
      const list =
        form.get('pageIndex') === '1'
          ? Array.from({ length: 10 }, (_, index) => item(String(index), '007001', `직원 ${index}`))
          : [item('10', '007001', '직원 10'), item('11', '007001', '직원 11')];
      return new Response(JSON.stringify({ cnt: 12, list }));
    };
    const items = await listCleaneye(fetcher, '709001');
    assert.equal(items.length, 12);
    assert.deepEqual(seen, ['709001:1', '709001:2']);
  });

  it('keeps only the 모집분야 section, not the nav header that also says 기관정보', () => {
    const body = parseCleaneyeBody(page('모집분야 및 인원 기술(통신) 6급 네트워크 설비 관리'));
    assert.equal(body, '모집분야 및 인원 기술(통신) 6급 네트워크 설비 관리');
    assert.equal(parseCleaneyeBody('<p>공지 없음</p>'), '');
  });

  it('keeps the published monthly pay separately from the shortened description', () => {
    const body = `모집분야 및 인원 네트워크 운영 ${'업무 안내 '.repeat(120)} 급여: 월 300만원 근무시간: 주 40시간`;
    const posting = toCleaneyePosting(item('1', '007001', '전산 채용'), body);
    assert.equal(posting.salary, '급여: 월 300만원');
    assert.ok(posting.description.includes('급여: 월 300만원'));
  });

  it('reads only capital-area candidates and keeps those whose detail is an IT job', async () => {
    const fetched = [];
    const items = [
      item('000004', '007008', '2026 하반기 신입직원 채용 공고'),
      item('000005', '007012', '2026 하반기 신입직원 채용 공고'),
      item('000006', '007001', '기간제 간호사 채용 공고'),
      item('000007', '007004', '2026년 직원 채용'),
    ];
    const fetcher = async (url, init) => {
      if (url.endsWith('selectYpRecruitment.do')) {
        const status = new URLSearchParams(String(init?.body)).get('status');
        const list = status === '709001' ? items : [];
        return new Response(JSON.stringify({ cnt: list.length, list }));
      }
      const seq = new URL(url).searchParams.get('entSeq');
      fetched.push(seq);
      const body =
        seq === '000004'
          ? '모집분야 및 인원 기술(통신) 6급 정보통신망, 스위치 및 네트워크 설비 관리, 정보보안사고 초동 대응'
          : '모집분야 및 인원 수영장 안전요원';
      return new Response(page(body));
    };
    const harvest = await collectCleaneye(fetcher, { budget: 10 });
    assert.deepEqual(fetched.sort(), ['000004', '000007']);
    assert.equal(harvest.listed, 4);
    assert.equal(harvest.candidates, 2);
    assert.equal(harvest.postings.length, 1);
    const [posting] = harvest.postings;
    assert.equal(posting.id, 'cleaneye-2026-B000771-000004');
    assert.equal(
      posting.url,
      'https://job.cleaneye.go.kr/user/ypCareersData.do?empyear=2026&ypEntId=B000771&entSeq=000004'
    );
    assert.equal(posting.location, '경기');
    assert.equal(posting.deadline, '2026-10-20T14:59:59Z');
    assert.ok(posting.terms.includes('네트워크'));
  });

  it('keeps page 1 postings and counts page 2 timeout in failed', async () => {
    const fetcher = async (url, init) => {
      if (url.endsWith('selectYpRecruitment.do')) {
        const form = new URLSearchParams(String(init?.body));
        if (form.get('status') === '709002')
          return new Response(JSON.stringify({ cnt: 0, list: [] }));
        if (form.get('pageIndex') === '1') {
          return new Response(
            JSON.stringify({
              cnt: 20,
              list: [item('000011', '007001', '정보보안 운영 채용')],
            })
          );
        }
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      return new Response(page('모집분야 및 인원 정보보안 및 방화벽 운영'));
    };

    const harvest = await collectCleaneye(fetcher, { budget: 10 });
    assert.equal(harvest.listed, 1);
    assert.equal(harvest.failed, 1);
    assert.equal(harvest.postings.length, 1);
    assert.equal(harvest.postings[0].id, 'cleaneye-2026-B000771-000011');
  });

  it('keeps open postings when the upcoming status list fails and excludes non-IT titles', async () => {
    const fetcher = async (url, init) => {
      if (url.endsWith('selectYpRecruitment.do')) {
        const form = new URLSearchParams(String(init?.body));
        if (form.get('status') === '709002') {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        }
        return new Response(
          JSON.stringify({
            cnt: 1,
            list: [item('000012', '007001', '전산 채용')],
          })
        );
      }
      return new Response(page('모집분야 및 인원 전산 및 네트워크 운영'));
    };

    const harvest = await collectCleaneye(fetcher, { budget: 10 });
    assert.equal(harvest.failed, 1);
    assert.equal(harvest.postings.length, 1);
    assert.equal(harvest.postings[0].id, 'cleaneye-2026-B000771-000012');
    assert.equal(
      toCleaneyePosting(item('000013', '007001', '기간제 간호사 채용'), '모집분야 및 인원 전산'),
      null
    );
  });

  it('fails fast when the first status times out instead of probing upcoming status', async () => {
    const seenStatuses = [];
    const fetcher = async (_url, init) => {
      seenStatuses.push(new URLSearchParams(String(init?.body)).get('status'));
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };

    await assert.rejects(collectCleaneye(fetcher, { budget: 10 }), /timeout/i);
    assert.deepEqual(seenStatuses, ['709001', '709001']);
  });
});
