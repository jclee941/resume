import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CLOCK_SKEW_S,
  MAX_BASELINE_IDS_PER_DEVICE,
  MAX_TRANSIENT_POLL_ERRORS,
  PushbulletSmsError,
  extractRememberMfaCode,
  openPushbulletSmsInbox,
  waitForPushbulletRememberCode,
} from '../pushbullet-sms.js';

describe('extractRememberMfaCode', () => {
  it('extracts Remember verification codes and ignores non-Remember or malformed SMS', () => {
    assert.equal(
      extractRememberMfaCode('[Web발신]\n[인증번호: 482910] 리멤버 인증번호를 입력해주세요.'),
      '482910'
    );
    assert.equal(extractRememberMfaCode('[Remember] Verification code: 739102'), '739102');
    assert.equal(extractRememberMfaCode('[리멤버] 인증번호는 [1234]입니다.'), '1234');

    assert.equal(
      extractRememberMfaCode('[Web발신]\n[KT] 본인확인 인증번호[123456]입니다. "타인 노출 금지"'),
      null
    );
    assert.equal(extractRememberMfaCode('[카카오 계정] 인증번호 654321'), null);
    assert.equal(
      extractRememberMfaCode('Remember: never share your verification code 123456'),
      null
    );
    assert.equal(extractRememberMfaCode('Please remember your verification code 123456'), null);
    assert.equal(extractRememberMfaCode('Remember verification code: 123456'), '123456');
    assert.equal(extractRememberMfaCode('리멤버 고객센터 문의 15880000'), null);
    assert.equal(extractRememberMfaCode('[리멤버] 인증번호: 123'), null);
    assert.equal(extractRememberMfaCode('[리멤버] 인증번호: 123456789'), null);
    assert.equal(extractRememberMfaCode(null), null);
    assert.equal(extractRememberMfaCode(123456), null);
  });
});

describe('openPushbulletSmsInbox & waitForPushbulletRememberCode', () => {
  it('captures baseline IDs, ignores stale/non-incoming messages, and returns the newest Remember OTP', async () => {
    const sentAtMs = 1_796_805_000_000;
    const sentAtS = Math.floor(sentAtMs / 1000);
    let pollRound = 0;

    const fetchImpl = async (url, init) => {
      assert.equal(init.headers['Access-Token'], 'pb-secret-token');
      const target = String(url);
      if (target.endsWith('/v2/devices')) {
        return Response.json({
          devices: [
            { iden: 'dev-inactive', active: false, has_sms: true },
            { iden: 'dev-no-sms', active: true, has_sms: false },
            { iden: 'dev-phone', active: true, has_sms: true },
          ],
        });
      }
      if (target.endsWith('/v2/permanents/dev-phone_threads')) {
        pollRound += 1;
        if (pollRound === 1) {
          return Response.json({
            encrypted: false,
            threads: [
              {
                id: '1510',
                latest: {
                  id: '5530',
                  direction: 'incoming',
                  timestamp: sentAtS,
                  body: '[Web발신]\n[인증번호: 000111] 리멤버 인증번호를 입력해주세요.',
                },
              },
            ],
          });
        }
        return Response.json({
          encrypted: false,
          threads: [
            {
              id: '1510',
              latest: {
                id: '5530',
                direction: 'incoming',
                timestamp: sentAtS,
                body: '[Web발신]\n[인증번호: 000111] 리멤버 인증번호를 입력해주세요.',
              },
            },
            {
              id: '1511',
              latest: {
                id: '5531',
                direction: 'outgoing',
                timestamp: sentAtS + 2,
                body: '[Remember] Verification code: 111222',
              },
            },
            {
              id: '1512',
              latest: {
                id: '5532',
                direction: 'incoming',
                timestamp: sentAtS - CLOCK_SKEW_S - 5,
                body: '[Remember] Verification code: 333444',
              },
            },
            {
              id: '11',
              latest: {
                id: '5533',
                direction: 'incoming',
                timestamp: sentAtS + 5,
                body: '[KT] 본인확인 인증번호[555666]입니다.',
              },
            },
            {
              id: '1513',
              latest: {
                id: '5534',
                direction: 'incoming',
                timestamp: sentAtS + 3,
                body: '[Web발신]\n[인증번호: 654321] 리멤버 인증번호를 입력해주세요.',
              },
            },
            {
              id: '1514',
              latest: {
                id: '5535',
                direction: 'incoming',
                timestamp: sentAtS + 7,
                body: '[Web발신]\n[인증번호: 987654] 리멤버 인증번호를 입력해주세요.',
              },
            },
          ],
        });
      }
      throw new Error(`unexpected ${target}`);
    };

    const inbox = await openPushbulletSmsInbox(
      { PUSHBULLET_API_KEY: 'pb-secret-token' },
      { fetchImpl }
    );
    assert.deepEqual(inbox.deviceIds, ['dev-phone']);
    assert.deepEqual(inbox.snapshotSeen(), { 'dev-phone': ['5530'] });

    let now = sentAtMs;
    const result = await waitForPushbulletRememberCode(inbox, {
      sentAt: sentAtMs,
      timeoutMs: 10_000,
      intervalMs: 1_000,
      clock: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });
    assert.deepEqual(result, { ok: true, code: '987654' });
  });

  it('rejects missing token, no SMS devices, E2E encrypted SMS, and hides secrets from errors', async () => {
    await assert.rejects(
      openPushbulletSmsInbox({}),
      (err) => err instanceof PushbulletSmsError && err.code === 'PUSHBULLET_NOT_CONFIGURED'
    );

    await assert.rejects(
      openPushbulletSmsInbox(
        { PUSHBULLET_API_KEY: 'pb-secret-token' },
        {
          fetchImpl: async () =>
            Response.json({ devices: [{ iden: 'pc', active: true, has_sms: false }] }),
        }
      ),
      (err) => err instanceof PushbulletSmsError && err.code === 'PUSHBULLET_NO_SMS_DEVICE'
    );

    await assert.rejects(
      openPushbulletSmsInbox(
        { PUSHBULLET_API_KEY: 'pb-secret-token' },
        {
          fetchImpl: async (url) => {
            if (String(url).endsWith('/v2/devices')) {
              return Response.json({ devices: [{ iden: 'd1', active: true, has_sms: true }] });
            }
            return Response.json({ encrypted: true, threads: [] });
          },
        }
      ),
      (err) => err instanceof PushbulletSmsError && err.code === 'PUSHBULLET_ENCRYPTED'
    );

    await assert.rejects(
      openPushbulletSmsInbox(
        { PUSHBULLET_API_KEY: 'pb-secret-token' },
        {
          fetchImpl: async () => new Response('RAW_SECRET_BODY pb-secret-token', { status: 401 }),
        }
      ),
      (err) =>
        err instanceof PushbulletSmsError &&
        err.code === 'PUSHBULLET_UNAVAILABLE' &&
        !err.message.includes('pb-secret-token') &&
        !err.message.includes('RAW_SECRET_BODY')
    );
  });

  it('recovers from transient errors under cap and terminates on encrypted, unavailable, and timeout', async () => {
    const sentAt = 1_796_805_000_000;
    let now = sentAt;
    let calls = 0;
    const recovered = await waitForPushbulletRememberCode(
      {
        deviceIds: ['d1'],
        snapshotSeen: () => ({}),
        readCode: async () => {
          calls += 1;
          if (calls < 3) throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', 'HTTP 503');
          return '424242';
        },
      },
      {
        sentAt,
        timeoutMs: 10_000,
        intervalMs: 1_000,
        clock: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }
    );
    assert.deepEqual(recovered, { ok: true, code: '424242' });

    now = sentAt;
    const unavailable = await waitForPushbulletRememberCode(
      {
        deviceIds: ['d1'],
        snapshotSeen: () => ({}),
        readCode: async () => {
          throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', 'HTTP 502');
        },
      },
      {
        sentAt,
        timeoutMs: 20_000,
        intervalMs: 1_000,
        clock: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }
    );
    assert.deepEqual(unavailable, { ok: false, reason: 'PUSHBULLET_UNAVAILABLE' });

    const encrypted = await waitForPushbulletRememberCode(
      {
        deviceIds: ['d1'],
        snapshotSeen: () => ({}),
        readCode: async () => {
          throw new PushbulletSmsError('PUSHBULLET_ENCRYPTED');
        },
      },
      { sentAt, timeoutMs: 20_000, intervalMs: 1_000, clock: () => sentAt }
    );
    assert.deepEqual(encrypted, { ok: false, reason: 'PUSHBULLET_ENCRYPTED' });
    assert.equal(MAX_TRANSIENT_POLL_ERRORS, 3);

    now = sentAt;
    const timedOut = await waitForPushbulletRememberCode(
      {
        deviceIds: ['d1'],
        snapshotSeen: () => ({}),
        readCode: async () => null,
      },
      {
        sentAt,
        timeoutMs: 2_500,
        intervalMs: 1_000,
        clock: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }
    );
    assert.deepEqual(timedOut, { ok: false, reason: 'PUSHBULLET_TIMEOUT' });
  });

  it('keeps the newest MAX_BASELINE_IDS_PER_DEVICE thread IDs when threads are ordered newest-first', async () => {
    const baseTs = 1_796_805_000;
    const total = MAX_BASELINE_IDS_PER_DEVICE + 5;
    // Pushbullet _threads returns newest-first (index 0 has highest timestamp)
    const threads = Array.from({ length: total }, (_, idx) => {
      const rank = total - idx;
      return {
        id: `t-${rank}`,
        latest: {
          id: `msg-${rank}`,
          direction: 'incoming',
          timestamp: baseTs + rank,
          body: 'noise',
        },
      };
    });

    const inbox = await openPushbulletSmsInbox(
      { PUSHBULLET_API_KEY: 'pb-secret-token' },
      {
        fetchImpl: async (url) => {
          if (String(url).endsWith('/v2/devices')) {
            return Response.json({ devices: [{ iden: 'd-sort', active: true, has_sms: true }] });
          }
          return Response.json({ encrypted: false, threads });
        },
      }
    );

    const seenIds = inbox.snapshotSeen()['d-sort'];
    assert.equal(seenIds.length, MAX_BASELINE_IDS_PER_DEVICE);
    assert.equal(seenIds[0], `msg-${total}`);
    assert.equal(seenIds.includes(`msg-${total - 1}`), true);
    assert.equal(seenIds.includes('msg-1'), false);
    assert.equal(seenIds.includes('msg-5'), false);
  });
});
